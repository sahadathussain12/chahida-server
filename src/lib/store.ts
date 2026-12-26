import { Order } from "../data/products";
import { getDb } from "./mongodb";
// In-memory fallback store (preview). Uses MongoDB when MONGODB_URI is set.
const mem: Order[] = [];
const processedKeys = new Set<string>();
export async function saveOrderServer(order: Order) {
  const db = await getDb();
  if (db)
    await db
      .collection("orders")
      .updateOne({ orderNumber: order.orderNumber }, { $set: order }, { upsert: true });
  else if (!mem.find((o) => o.orderNumber === order.orderNumber)) mem.unshift(order);
  return order;
}
export async function getOrderServer(orderNumber: string) {
  const db = await getDb();
  if (db) return db.collection("orders").findOne({ orderNumber });
  return mem.find((o) => o.orderNumber === orderNumber) || null;
}
export async function listOrdersServer() {
  const db = await getDb();
  if (db) return db.collection("orders").find({}).sort({ createdAt: -1 }).limit(100).toArray();
  return mem;
}
export async function updateOrderStatusServer(
  orderNumber: string,
  patch: { orderStatus?: string; paymentStatus?: string },
) {
  const db = await getDb();
  if (db) {
    const r = await db.collection("orders").updateOne({ orderNumber }, { $set: patch });
    return r.matchedCount > 0 ? db.collection("orders").findOne({ orderNumber }) : null;
  }
  const order = mem.find((o) => o.orderNumber === orderNumber);
  if (!order) return null;
  Object.assign(order, patch);
  return order;
}
export function claimIdempotency(key: string) {
  if (processedKeys.has(key)) return false;
  processedKeys.add(key);
  return true;
}

// ---- Products (seed/in-memory, MongoDB when MONGODB_URI is set) ----
import { PRODUCTS, Product } from "../data/products";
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
import { User, hashPassword } from "./auth";

const memUsers: User[] = [];
let seedDone = false;

export const DEMO_ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL || "admin@chahida.local";
const DEMO_ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || "Admin1234";

// Demo admin so Sahadat can log in and see the ADMIN role.
// DEMO ONLY — change/remove before real launch (see README).
export async function ensureSeedAdmin() {
  if (seedDone) return;
  seedDone = true;
  const existing = await findUserByEmail(DEMO_ADMIN_EMAIL);
  if (existing) return;
  await createUser({
    id: "user-admin-demo",
    name: "Chahida Admin (Demo)",
    email: DEMO_ADMIN_EMAIL,
    passwordHash: hashPassword(DEMO_ADMIN_PASSWORD),
    role: "ADMIN",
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

/** Link a Google identity to an existing email/password account, preserving role. */
export async function linkGoogleId(userId: string, googleId: string): Promise<User | null> {
  const db = await getDb();
  if (db) {
    await db.collection("users").updateOne({ id: userId }, { $set: { googleId } });
    return findUserById(userId);
  }
  const user = memUsers.find((u) => u.id === userId);
  if (!user) return null;
  user.googleId = googleId;
  return user;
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
export interface AppNotification { id:string; title:string; body:string; channel:string; isRead:boolean; createdAt:string }
let memNotifications: AppNotification[]=[{id:"welcome",title:"Welcome to Chahida 🎉",body:"Your everyday needs, at one address.",channel:"IN_APP",isRead:false,createdAt:new Date().toISOString()}];
export async function listNotifications():Promise<AppNotification[]>{
  const db=await getDb();
  if(db){const rows=await db.collection("notifications").find({}).sort({createdAt:-1}).limit(50).toArray(); if(rows.length) return rows.map(({_id,...x}:any)=>x); }
  return memNotifications;
}
export async function createNotification(title:string,body:string){
  const n:AppNotification={id:`notif-${Date.now()}`,title,body,channel:"IN_APP",isRead:false,createdAt:new Date().toISOString()};
  const db=await getDb(); if(db) await db.collection("notifications").insertOne({...n}); else memNotifications.unshift(n);
  return n;
}
export async function markNotificationRead(id:string){
  const db=await getDb();
  if(db){const x=await db.collection("notifications").updateOne({id},{$set:{isRead:true}}); return x.matchedCount>0;}
  const n=memNotifications.find(x=>x.id===id); if(n)n.isRead=true; return !!n;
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
