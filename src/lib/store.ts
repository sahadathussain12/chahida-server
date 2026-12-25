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
export async function listOrdersServer() {
  const db = await getDb();
  if (db) return db.collection("orders").find({}).sort({ createdAt: -1 }).limit(100).toArray();
  return mem;
}
export function claimIdempotency(key: string) {
  if (processedKeys.has(key)) return false;
  processedKeys.add(key);
  return true;
}

// ---- Products (seed/in-memory, MongoDB when MONGODB_URI is set) ----
import { PRODUCTS, Product } from "../data/products";
let memProducts: Product[] = [...PRODUCTS];

export async function listProducts(category?: string) {
  const db = await getDb();
  if (db) {
    const rows = await db
      .collection("products")
      .find(category ? { category } : {})
      .toArray();
    if (rows.length) return rows;
  }
  return category ? memProducts.filter((x) => x.category === category) : memProducts;
}

export async function createProduct(input: Partial<Product>) {
  const product = {
    id: input.id || `product-${Date.now()}`,
    slug: input.slug || input.id || `product-${Date.now()}`,
    title: input.title || "Untitled",
    bn: input.bn || "",
    category: input.category || "electronics",
    price: Number(input.price) || 0,
    discountPrice: input.discountPrice,
    stock: Number(input.stock) || 0,
    warrantyMonths: Number(input.warrantyMonths) || 0,
    rating: Number(input.rating) || 0,
    emoji: input.emoji || "🛍️",
    tags: input.tags || [],
    desc: input.desc || "",
  } as Product;
  const db = await getDb();
  if (db) await db.collection("products").insertOne({ ...product });
  else memProducts.unshift(product);
  return product;
}

export async function updateProduct(id: string, patch: Partial<Product>) {
  const clean: Partial<Product> = { ...patch };
  delete (clean as any)._id;
  const db = await getDb();
  if (db) {
    await db.collection("products").updateOne({ id }, { $set: clean });
    return db.collection("products").findOne({ id });
  }
  const i = memProducts.findIndex((x) => x.id === id);
  if (i === -1) return null;
  memProducts[i] = { ...memProducts[i], ...clean, id };
  return memProducts[i];
}

export async function deleteProduct(id: string) {
  const db = await getDb();
  if (db) {
    const r = await db.collection("products").deleteOne({ id });
    return r.deletedCount > 0;
  }
  const before = memProducts.length;
  memProducts = memProducts.filter((x) => x.id !== id);
  return memProducts.length < before;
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

export async function createUser(user: User): Promise<User> {
  const db = await getDb();
  if (db) await db.collection("users").insertOne({ ...user });
  else memUsers.push(user);
  return user;
}
