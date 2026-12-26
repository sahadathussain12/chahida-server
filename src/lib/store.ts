import crypto from "crypto";
import { Order, PRODUCTS, Product } from "../data/products";
import { getDb } from "./mongodb";
import { Pagination, paginationMeta, PaginationMeta } from "./pagination";
// In-memory fallback store (preview). Uses MongoDB when MONGODB_URI is set.
// F7: when a database is expected but unreachable getDb() throws — this
// store never silently falls back to memory (see lib/mongodb.ts).
const mem: Order[] = [];
const processedKeys = new Set<string>();

// ── F5 stock reservation ────────────────────────────────────────────────────
// Order creation atomically checks + reduces stock for every item, or
// reserves nothing. Mongo: conditional findOneAndUpdate({stock: {$gte: qty}})
// per item with rollback of earlier items on failure — two buyers racing for
// the last unit cannot both succeed, even across server instances.
// In-memory: a mutex serialises order creation and the check+decrement is
// synchronous inside it. Seed products not yet in Mongo are materialised
// into the products collection on first reservation so their stock becomes
// durable and atomic too.
export class InsufficientStockError extends Error {
  status = 409;
  code = "INSUFFICIENT_STOCK";
  constructor(
    public productId: string,
    public title: string,
    public available: number,
    public requested: number,
  ) {
    super(
      available > 0
        ? `Only ${available} left in stock for ${title}`
        : `${title} is out of stock`,
    );
    this.name = "InsufficientStockError";
  }
}

type OrderItem = Order["items"][number];

let orderLock: Promise<unknown> = Promise.resolve();
function withOrderLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const run = orderLock.then(fn, fn);
  orderLock = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** In-memory reserve: validate all lines first, then decrement all. */
function reserveStockMem(items: OrderItem[]): void {
  for (const item of items) {
    const product = memProducts.find((x) => x.id === item.id);
    if (!product || product.stock < item.qty)
      throw new InsufficientStockError(item.id, item.title, product?.stock ?? 0, item.qty);
  }
  for (const item of items) memProducts.find((x) => x.id === item.id)!.stock -= item.qty;
}

function restoreStockMem(items: OrderItem[]): void {
  for (const item of items) {
    const product = memProducts.find((x) => x.id === item.id);
    if (product) product.stock += item.qty;
  }
}

async function reserveOneMongo(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, item: OrderItem) {
  const col = db.collection("products");
  const dec = () =>
    col.findOneAndUpdate(
      { id: item.id, deleted: { $ne: true }, stock: { $gte: item.qty } },
      { $inc: { stock: -item.qty } },
      { returnDocument: "after" },
    );
  if (await dec()) return;
  const row: any = await col.findOne({ id: item.id });
  if (row) throw new InsufficientStockError(item.id, item.title, row.deleted ? 0 : row.stock ?? 0, item.qty);
  // Seed product with no Mongo row yet: materialise it with stock reduced.
  const seed = PRODUCTS.find((x) => x.id === item.id);
  if (!seed || seed.stock < item.qty)
    throw new InsufficientStockError(item.id, item.title, seed?.stock ?? 0, item.qty);
  try {
    await col.insertOne({ ...normalizeProduct(seed), stock: seed.stock - item.qty });
  } catch (err: any) {
    // Another instance materialised it first — take the atomic path.
    if (err?.code === 11000 && (await dec())) return;
    if (err?.code === 11000) {
      const again: any = await col.findOne({ id: item.id });
      throw new InsufficientStockError(item.id, item.title, again?.stock ?? 0, item.qty);
    }
    throw err;
  }
}

async function restoreStockMongo(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  items: OrderItem[],
) {
  for (const item of items)
    await db
      .collection("products")
      .updateOne({ id: item.id, deleted: { $ne: true } }, { $inc: { stock: item.qty } })
      .catch((err) => console.error("Stock restore failed:", item.id, err?.message || err));
}

/**
 * Insert a NEW order only (S6), reserving stock first (F5). Never
 * upserts/overwrites an existing order: a duplicate orderNumber or
 * idempotencyKey returns the existing order and reserves nothing.
 * Throws InsufficientStockError (409) when any item cannot be fulfilled.
 */
export async function createOrderServer(
  order: Order,
): Promise<{ order: Order; duplicate: boolean }> {
  const existing = await findOrderByIdempotencyKey(order.idempotencyKey);
  if (existing) return { order: existing as Order, duplicate: true };
  const db = await getDb();
  if (!db) {
    return withOrderLock(() => {
      const dup =
        mem.find((o) => o.idempotencyKey === order.idempotencyKey) ||
        mem.find((o) => o.orderNumber === order.orderNumber);
      if (dup) return { order: dup, duplicate: true };
      reserveStockMem(order.items); // throws before anything is saved
      order.stockReserved = true;
      mem.unshift(order);
      return { order, duplicate: false };
    });
  }
  const reserved: OrderItem[] = [];
  try {
    for (const item of order.items) {
      await reserveOneMongo(db, item);
      reserved.push(item);
    }
  } catch (err) {
    await restoreStockMongo(db, reserved); // roll back partial reservation
    throw err;
  }
  order.stockReserved = true;
  try {
    await db.collection("orders").insertOne({ ...order });
  } catch (err: any) {
    await restoreStockMongo(db, reserved);
    if (err?.code === 11000) {
      const winner =
        (await findOrderByIdempotencyKey(order.idempotencyKey)) ||
        (await getOrderServer(order.orderNumber));
      if (winner) return { order: winner as Order, duplicate: true };
    }
    throw err;
  }
  return { order, duplicate: false };
}

export async function findOrderByIdempotencyKey(key?: string) {
  if (!key) return null;
  const db = await getDb();
  if (db) {
    const row: any = await db.collection("orders").findOne({ idempotencyKey: key });
    if (row) delete row._id;
    return row;
  }
  return mem.find((o) => o.idempotencyKey === key) || null;
}

/** Mark PAID exactly once; returns false when already paid (no re-notify). */
export async function markOrderPaidServer(orderNumber: string): Promise<boolean> {
  const patch = { paymentStatus: "PAID", orderStatus: "CONFIRMED" };
  const db = await getDb();
  if (db) {
    // Never resurrect a cancelled order via a late payment webhook.
    const r = await db
      .collection("orders")
      .updateOne(
        { orderNumber, paymentStatus: { $ne: "PAID" }, orderStatus: { $ne: "CANCELLED" } },
        { $set: patch },
      );
    return r.matchedCount > 0;
  }
  const order = mem.find((o) => o.orderNumber === orderNumber);
  if (!order || order.paymentStatus === "PAID" || order.orderStatus === "CANCELLED") return false;
  Object.assign(order, patch);
  return true;
}
export async function getOrderServer(orderNumber: string) {
  const db = await getDb();
  if (db) {
    const row: any = await db.collection("orders").findOne({ orderNumber });
    if (row) delete row._id;
    return row;
  }
  return mem.find((o) => o.orderNumber === orderNumber) || null;
}

export interface OrderPage {
  orders: Order[];
  pagination: PaginationMeta;
}

/**
 * F8: paginated order list with a real total (no more silent 100 cap).
 * Optionally scoped to one owner (F2 "my orders") and/or one status.
 */
export async function listOrdersServer(
  page: Pagination,
  filter: { userId?: string; orderStatus?: string } = {},
): Promise<OrderPage> {
  const db = await getDb();
  if (db) {
    const query: Record<string, unknown> = {};
    if (filter.userId) query.userId = filter.userId;
    if (filter.orderStatus) query.orderStatus = filter.orderStatus;
    const col = db.collection("orders");
    const [total, rows] = await Promise.all([
      col.countDocuments(query),
      col.find(query).sort({ createdAt: -1 }).skip(page.skip).limit(page.limit).toArray(),
    ]);
    return {
      orders: rows.map(({ _id, ...x }: any) => x) as Order[],
      pagination: paginationMeta(page, total),
    };
  }
  const all = mem
    .filter((o) => !filter.userId || o.userId === filter.userId)
    .filter((o) => !filter.orderStatus || o.orderStatus === filter.orderStatus)
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    orders: all.slice(page.skip, page.skip + page.limit),
    pagination: paginationMeta(page, all.length),
  };
}

/**
 * Every order, newest first, for aggregates (analytics / seller stats).
 * Streams the Mongo cursor in batches — totals stay correct past 100
 * orders instead of silently truncating (F8).
 */
export async function listAllOrdersServer(): Promise<Order[]> {
  const db = await getDb();
  if (!db)
    return mem.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const orders: Order[] = [];
  const cursor = db.collection("orders").find({}).sort({ createdAt: -1 }).batchSize(500);
  for await (const row of cursor) {
    const { _id, ...order } = row as any;
    orders.push(order as Order);
  }
  return orders;
}

/**
 * Change order/payment status. F5: transitioning to CANCELLED restores the
 * reserved stock exactly once (claimed atomically via stockRestored);
 * cancelling an already-cancelled order is a no-op for stock. Moving a
 * cancelled order back to a live status re-reserves stock and can throw
 * InsufficientStockError. Legacy orders without stockReserved never
 * restore (their stock was never reduced).
 */
export async function updateOrderStatusServer(
  orderNumber: string,
  patch: { orderStatus?: string; paymentStatus?: string },
) {
  const db = await getDb();
  if (!db) {
    return withOrderLock(() => {
      const order = mem.find((o) => o.orderNumber === orderNumber);
      if (!order) return null;
      const cancelling = patch.orderStatus === "CANCELLED" && order.orderStatus !== "CANCELLED";
      const uncancelling =
        patch.orderStatus !== undefined &&
        patch.orderStatus !== "CANCELLED" &&
        order.orderStatus === "CANCELLED";
      if (uncancelling && order.stockReserved && order.stockRestored) {
        reserveStockMem(order.items); // throws → status stays CANCELLED
        order.stockRestored = false;
      }
      Object.assign(order, patch);
      if (cancelling && order.stockReserved && !order.stockRestored) {
        order.stockRestored = true;
        restoreStockMem(order.items);
      }
      return order;
    });
  }
  const col = db.collection("orders");
  const current: any = await col.findOne({ orderNumber });
  if (!current) return null;
  const cancelling = patch.orderStatus === "CANCELLED" && current.orderStatus !== "CANCELLED";
  const uncancelling =
    patch.orderStatus !== undefined &&
    patch.orderStatus !== "CANCELLED" &&
    current.orderStatus === "CANCELLED";
  if (cancelling && current.stockReserved && !current.stockRestored) {
    // Atomic claim: only the caller that flips stockRestored restores.
    const claimed = await col.findOneAndUpdate(
      { orderNumber, stockReserved: true, stockRestored: { $ne: true }, orderStatus: { $ne: "CANCELLED" } },
      { $set: { ...patch, stockRestored: true } },
      { returnDocument: "after" },
    );
    if (claimed) {
      await restoreStockMongo(db, current.items || []);
      const { _id, ...order } = claimed as any;
      return order;
    }
    // Lost the race — another cancel already restored; fall through.
  }
  if (uncancelling && current.stockReserved && current.stockRestored) {
    const reserved: OrderItem[] = [];
    try {
      for (const item of current.items || []) {
        await reserveOneMongo(db, item);
        reserved.push(item);
      }
    } catch (err) {
      await restoreStockMongo(db, reserved);
      throw err;
    }
    await col.updateOne({ orderNumber }, { $set: { ...patch, stockRestored: false } });
    return getOrderServer(orderNumber);
  }
  await col.updateOne({ orderNumber }, { $set: patch });
  return getOrderServer(orderNumber);
}
export function claimIdempotency(key: string) {
  if (processedKeys.has(key)) return false;
  processedKeys.add(key);
  return true;
}

// ---- Products (seed/in-memory, MongoDB when MONGODB_URI is set) ----
let memProducts: Product[] = [...PRODUCTS];

export const OFFICIAL_SELLER_ID = "chahida-official";
export const OFFICIAL_SELLER_NAME = "Chahida Official";

/** Older Mongo rows may not have seller fields yet — treat them as official. */
function normalizeProduct(row: any): Product {
  const { _id, deleted, ...product } = row || {};
  return {
    ...product,
    sellerId: product.sellerId || OFFICIAL_SELLER_ID,
    sellerName: product.sellerName || OFFICIAL_SELLER_NAME,
  } as Product;
}

async function allProducts(): Promise<Product[]> {
  const db = await getDb();
  if (!db) return memProducts.map(normalizeProduct);

  // Merge database rows over the seed catalog. This keeps official seed
  // products visible even after a seller creates the first Mongo product,
  // while seller/admin edits and delete tombstones in Mongo win by id.
  const rows = await db.collection("products").find({}).toArray();
  const byId = new Map<string, Product>();
  for (const seed of PRODUCTS) byId.set(seed.id, normalizeProduct(seed));
  for (const row of rows) {
    if ((row as any).deleted) byId.delete(String((row as any).id));
    else {
      const product = normalizeProduct(row);
      byId.set(product.id, product);
    }
  }
  return [...byId.values()];
}

export async function listProducts(category?: string) {
  const products = await allProducts();
  return category ? products.filter((x) => x.category === category) : products;
}

export async function getProductById(id: string): Promise<Product | null> {
  return (await allProducts()).find((x) => x.id === id) || null;
}

export async function listProductsBySeller(sellerId: string): Promise<Product[]> {
  return (await allProducts()).filter((x) => x.sellerId === sellerId);
}

export async function createProduct(input: Partial<Product>) {
  const id = input.id || `product-${Date.now()}`;
  const product = {
    id,
    slug: input.slug || id,
    title: input.title || "Untitled",
    bn: input.bn || "",
    category: input.category || "electronics",
    price: Number(input.price) || 0,
    discountPrice: input.discountPrice,
    stock: Number(input.stock) || 0,
    warrantyMonths: Number(input.warrantyMonths) || 0,
    rating: Number(input.rating) || 0,
    emoji: input.emoji || "🛍️",
    image: input.image || "",
    tags: input.tags || [],
    desc: input.desc || "",
    sellerId: input.sellerId || OFFICIAL_SELLER_ID,
    sellerName: input.sellerName || OFFICIAL_SELLER_NAME,
  } as Product;
  const db = await getDb();
  if (db) await db.collection("products").insertOne({ ...product });
  else memProducts.unshift(product);
  return product;
}

export async function updateProduct(id: string, patch: Partial<Product>) {
  const existing = await getProductById(id);
  if (!existing) return null;
  const clean: Partial<Product> = { ...patch };
  delete (clean as any)._id;
  // Ownership is decided by the server, never by a product form.
  delete clean.sellerId;
  delete clean.sellerName;
  const updated = { ...existing, ...clean, id };

  const db = await getDb();
  if (db) {
    await db
      .collection("products")
      .updateOne({ id }, { $set: { ...updated, deleted: false } }, { upsert: true });
    return updated;
  }
  const i = memProducts.findIndex((x) => x.id === id);
  if (i === -1) memProducts.unshift(updated);
  else memProducts[i] = updated;
  return updated;
}

export async function deleteProduct(id: string) {
  const existing = await getProductById(id);
  if (!existing) return false;
  const db = await getDb();
  if (db) {
    // Tombstone so a deleted official seed product does not reappear when
    // the seed catalog is merged with Mongo rows.
    await db
      .collection("products")
      .updateOne({ id }, { $set: { id, slug: existing.slug, deleted: true } }, { upsert: true });
    return true;
  }
  memProducts = memProducts.filter((x) => x.id !== id);
  return true;
}

// ---- Users (auth) — seed/in-memory, MongoDB "users" when MONGODB_URI is set ----
import { User, hashPassword, isProduction } from "./auth";

const memUsers: User[] = [];
let seedDone = false;

export const DEMO_ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL || "admin@chahida.local";

// Demo admin so Sahadat can log in locally and see the ADMIN role.
// S3: in production there is NO default admin. An admin is seeded there only
// when SEED_ADMIN_EMAIL + a strong SEED_ADMIN_PASSWORD are set explicitly in
// env (never the demo password). Existing demo admins in a production DB
// must be removed/rotated by hand — code never deletes data.
export async function ensureSeedAdmin() {
  if (seedDone) return;
  let email = DEMO_ADMIN_EMAIL;
  let password = process.env.SEED_ADMIN_PASSWORD || "Admin1234";
  if (isProduction()) {
    email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase() || "";
    password = process.env.SEED_ADMIN_PASSWORD || "";
    if (!email || password.length < 12 || password === "Admin1234") { seedDone = true; return; }
  }
  const existing = await findUserByEmail(email);
  seedDone = true; // set only after the DB answered, so a F7 outage can retry
  if (existing) return;
  await createUser({
    id: "user-admin-demo",
    name: "Chahida Admin (Demo)",
    email,
    passwordHash: hashPassword(password),
    role: "ADMIN",
    emailVerified: true,
    tokenVersion: 0,
    createdAt: new Date().toISOString(),
  });
}

export async function findUserByEmail(email: string): Promise<User | null> {
  const clean = email.trim().toLowerCase();
  const db = await getDb();
  if (db) return (await db.collection("users").findOne({ email: clean })) as User | null;
  return memUsers.find((u) => u.email === clean) || null;
}

export async function findUserById(id: string): Promise<User | null> {
  const db = await getDb();
  if (db) return (await db.collection("users").findOne({ id })) as User | null;
  return memUsers.find((u) => u.id === id) || null;
}

export async function findUserByGoogleId(googleId: string): Promise<User | null> {
  const db = await getDb();
  if (db) return (await db.collection("users").findOne({ googleId })) as User | null;
  return memUsers.find((u) => u.googleId === googleId) || null;
}

export async function updateUser(userId: string, patch: Partial<User>): Promise<User | null> {
  const db = await getDb();
  if (db) {
    await db.collection("users").updateOne({ id: userId }, { $set: patch });
    return findUserById(userId);
  }
  const user = memUsers.find((u) => u.id === userId);
  if (!user) return null;
  Object.assign(user, patch);
  return user;
}

/**
 * Link a Google identity to an existing account, preserving role (S7).
 * Email/password signup never proved ownership of the email, so when Google
 * (verified email) links to such an account, the old password and every old
 * token are invalidated — whoever registered the email first keeps nothing.
 */
export async function linkGoogleId(userId: string, googleId: string): Promise<User | null> {
  const user = await findUserById(userId);
  if (!user) return null;
  if (user.googleId && user.googleId !== googleId) return null; // different Google account
  const patch: Partial<User> = { googleId, emailVerified: true };
  if (!user.emailVerified) {
    patch.passwordHash = hashPassword(crypto.randomBytes(32).toString("hex"));
    patch.tokenVersion = (user.tokenVersion ?? 0) + 1;
  }
  return updateUser(userId, patch);
}

export async function createUser(user: User): Promise<User> {
  const db = await getDb();
  if (db) await db.collection("users").insertOne({ ...user });
  else memUsers.push(user);
  return user;
}

// ---- Coupons + delivery zones (seed/in-memory, MongoDB when MONGODB_URI is set) ----
import { Coupon, DeliveryZone, SEED_COUPONS, SEED_ZONES } from "../data/commerce";
let memCoupons: Coupon[] = [...SEED_COUPONS];
let memZones: DeliveryZone[] = [...SEED_ZONES];

export async function listCoupons(): Promise<Coupon[]> {
  const db = await getDb();
  if (db) {
    const rows = await db.collection("coupons").find({}).toArray();
    if (rows.length) return rows as unknown as Coupon[];
  }
  return memCoupons;
}

export async function findCoupon(code: string): Promise<Coupon | null> {
  const clean = code.trim().toUpperCase();
  return (await listCoupons()).find((c) => c.code === clean) || null;
}

export async function createCoupon(input: Partial<Coupon>): Promise<Coupon> {
  const coupon: Coupon = {
    code: String(input.code || "").trim().toUpperCase(),
    type: input.type === "FLAT" || input.type === "FREE_DELIVERY" ? input.type : "PERCENT",
    value: Number(input.value) || 0,
    minOrder: Number(input.minOrder) || 0,
    expiresAt: input.expiresAt || undefined,
    active: input.active !== false,
    description: input.description || undefined,
  };
  const db = await getDb();
  if (db)
    await db.collection("coupons").updateOne({ code: coupon.code }, { $set: coupon }, { upsert: true });
  else {
    memCoupons = memCoupons.filter((c) => c.code !== coupon.code);
    memCoupons.unshift(coupon);
  }
  return coupon;
}

export async function deleteCoupon(code: string) {
  const clean = code.trim().toUpperCase();
  const db = await getDb();
  if (db) {
    const r = await db.collection("coupons").deleteOne({ code: clean });
    return r.deletedCount > 0;
  }
  const before = memCoupons.length;
  memCoupons = memCoupons.filter((c) => c.code !== clean);
  return memCoupons.length < before;
}

export async function listZones(): Promise<DeliveryZone[]> {
  const db = await getDb();
  if (db) {
    const rows = await db.collection("zones").find({}).toArray();
    if (rows.length) return rows as unknown as DeliveryZone[];
  }
  return memZones;
}

export async function createZone(input: Partial<DeliveryZone>): Promise<DeliveryZone> {
  const zone: DeliveryZone = {
    id: input.id || `zone-${Date.now()}`,
    name: String(input.name || "Untitled zone"),
    charge: Number(input.charge) || 0,
    freeAbove:
      input.freeAbove === null || input.freeAbove === undefined || Number(input.freeAbove) <= 0
        ? null
        : Number(input.freeAbove),
  };
  const db = await getDb();
  if (db)
    await db.collection("zones").updateOne({ id: zone.id }, { $set: zone }, { upsert: true });
  else {
    memZones = memZones.filter((z) => z.id !== zone.id);
    memZones.push(zone);
  }
  return zone;
}

export async function deleteZone(id: string) {
  const db = await getDb();
  if (db) {
    const r = await db.collection("zones").deleteOne({ id });
    return r.deletedCount > 0;
  }
  const before = memZones.length;
  memZones = memZones.filter((z) => z.id !== id);
  return memZones.length < before;
}

// ---- Notifications (in-app; MongoDB "notifications" when set) ----
// S5: every notification has an owner. USER notifications go to one userId;
// ADMIN alerts (new order, payment) are visible to admins only. Legacy rows
// without an owner are treated as admin-only, never shown to customers.
export interface AppNotification {
  id: string; title: string; body: string; channel: string; isRead: boolean; createdAt: string;
  userId?: string | null; audience?: "USER" | "ADMIN";
}
let memNotifications: AppNotification[] = [];
function canSee(n: AppNotification, userId: string, isAdmin: boolean): boolean {
  if (n.userId) return n.userId === userId;
  return isAdmin; // admin alerts + legacy unowned rows
}
export async function listNotifications(userId: string, isAdmin: boolean): Promise<AppNotification[]> {
  const db = await getDb();
  const rows: AppNotification[] = db
    ? (await db.collection("notifications").find({}).sort({ createdAt: -1 }).limit(200).toArray())
        .map(({ _id, ...x }: any) => x)
    : memNotifications;
  return rows.filter((n) => canSee(n, userId, isAdmin)).slice(0, 50);
}
export async function createNotification(
  title: string,
  body: string,
  owner: { userId?: string | null; audience?: "USER" | "ADMIN" } = { audience: "ADMIN" },
) {
  const n: AppNotification = {
    id: `notif-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
    title, body, channel: "IN_APP", isRead: false, createdAt: new Date().toISOString(),
    userId: owner.userId ?? null,
    audience: owner.userId ? "USER" : owner.audience ?? "ADMIN",
  };
  const db = await getDb();
  if (db) await db.collection("notifications").insertOne({ ...n });
  else memNotifications.unshift(n);
  return n;
}
export async function markNotificationRead(id: string, userId: string, isAdmin: boolean) {
  const db = await getDb();
  if (db) {
    const row = (await db.collection("notifications").findOne({ id })) as AppNotification | null;
    if (!row || !canSee(row, userId, isAdmin)) return false;
    await db.collection("notifications").updateOne({ id }, { $set: { isRead: true } });
    return true;
  }
  const n = memNotifications.find((x) => x.id === id);
  if (!n || !canSee(n, userId, isAdmin)) return false;
  n.isRead = true;
  return true;
}
export async function countUsers(){const db=await getDb(); return db?db.collection("users").countDocuments():memUsers.length;}

// ---- Product reviews (MongoDB "reviews" when set, in-memory preview) ----
export interface Review {
  id: string; productId: string; userId: string; userName: string;
  rating: number; comment: string; createdAt: string; updatedAt: string;
}
let memReviews: Review[] = [];
export async function listReviews(productId: string): Promise<Review[]> {
  const db = await getDb();
  if (db) {
    const rows = await db.collection("reviews").find({ productId }).sort({ createdAt: -1 }).limit(100).toArray();
    return rows.map(({ _id, ...x }: any) => x) as Review[];
  }
  return memReviews.filter((r) => r.productId === productId);
}
/** One review per user per product: posting again updates the old review. */
export async function upsertReview(input: Omit<Review, "id" | "createdAt" | "updatedAt">): Promise<Review> {
  const now = new Date().toISOString();
  const db = await getDb();
  if (db) {
    const old = await db.collection("reviews").findOne({ productId: input.productId, userId: input.userId });
    const review: Review = { ...input, id: old?.id ?? `rev-${Date.now()}`, createdAt: old?.createdAt ?? now, updatedAt: now };
    await db.collection("reviews").updateOne(
      { productId: input.productId, userId: input.userId }, { $set: review }, { upsert: true });
    return review;
  }
  const old = memReviews.find((r) => r.productId === input.productId && r.userId === input.userId);
  if (old) { Object.assign(old, input, { updatedAt: now }); return old; }
  const review: Review = { ...input, id: `rev-${Date.now()}`, createdAt: now, updatedAt: now };
  memReviews.unshift(review);
  return review;
}
export async function deleteReview(id: string, userId: string, isAdmin: boolean) {
  const db = await getDb();
  if (db) {
    const r = await db.collection("reviews").deleteOne(isAdmin ? { id } : { id, userId });
    return r.deletedCount > 0;
  }
  const before = memReviews.length;
  memReviews = memReviews.filter((r) => !(r.id === id && (isAdmin || r.userId === userId)));
  return memReviews.length < before;
}
