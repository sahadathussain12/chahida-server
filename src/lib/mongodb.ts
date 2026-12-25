import { MongoClient, Db } from "mongodb";
// Singleton native-driver connection. Returns null when MONGODB_URI is not set,
// so the preview runs fully on seed/in-memory data without env vars.
let client: MongoClient | null = null;
let dbPromise: Promise<Db | null> | null = null;

// Indexes keep lookups fast when many users hit the server at once, and the
// unique ones stop duplicate accounts/orders at the database level.
async function ensureIndexes(db: Db) {
  try {
    await Promise.all([
      db.collection("users").createIndex({ email: 1 }, { unique: true }),
      db.collection("products").createIndex({ slug: 1 }, { unique: true }),
      db.collection("products").createIndex({ category: 1 }),
      db.collection("orders").createIndex({ orderNumber: 1 }, { unique: true }),
      // sparse: orders without an idempotency key must not collide on null.
      db.collection("orders").createIndex({ idempotencyKey: 1 }, { unique: true, sparse: true }),
      db.collection("orders").createIndex({ createdAt: -1 }),
      db.collection("coupons").createIndex({ code: 1 }, { unique: true }),
    ]);
  } catch (err) {
    // Existing duplicate data can block a unique index — log, don't crash.
    console.error("Mongo index setup warning:", err instanceof Error ? err.message : err);
  }
}

export async function getDb(): Promise<Db | null> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  if (!dbPromise) {
    dbPromise = (async () => {
      client = new MongoClient(uri, { maxPoolSize: 20 });
      await client.connect();
      const db = client.db(process.env.MONGODB_DB || "chahida");
      await ensureIndexes(db);
      return db;
    })().catch(() => null);
  }
  return dbPromise;
}
