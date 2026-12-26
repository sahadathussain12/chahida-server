import { MongoClient, Db } from "mongodb";

// Singleton native-driver connection.
//
// F7 — no silent in-memory fallback when a database is expected:
//  • MONGODB_URI set (any env) but unreachable → getDb() THROWS
//    DatabaseUnavailableError (routes answer 503), it never quietly
//    serves seed/in-memory data as if orders were being saved.
//  • Production without MONGODB_URI → also an error, unless the operator
//    explicitly opts into a throwaway preview with ALLOW_IN_MEMORY_DB=true.
//  • Dev without MONGODB_URI → in-memory preview (returns null), as before.
// Failed connects retry with backoff, then cool down briefly before the
// next request tries again — a transient Atlas blip self-heals.

export class DatabaseUnavailableError extends Error {
  status = 503;
  code = "DATABASE_UNAVAILABLE";
  constructor(message: string) {
    super(message);
    this.name = "DatabaseUnavailableError";
  }
}

let client: MongoClient | null = null;
let dbPromise: Promise<Db> | null = null;
let lastError: string | null = null;
let retryAfter = 0;
let connectAttempts = 0;

const num = (value: string | undefined, fallback: number) =>
  Number(value) > 0 ? Number(value) : fallback;

export function isProductionEnv(): boolean {
  return process.env.NODE_ENV === "production";
}

/** True when a real database is expected (URI set, or production). */
export function isDatabaseRequired(): boolean {
  if (process.env.MONGODB_URI?.trim()) return true;
  return isProductionEnv() && process.env.ALLOW_IN_MEMORY_DB !== "true";
}

async function ensureIndexes(db: Db) {
  try {
    await Promise.all([
      db.collection("users").createIndex({ email: 1 }, { unique: true }),
      db.collection("products").createIndex({ slug: 1 }, { unique: true }),
      db.collection("products").createIndex({ category: 1 }),
      db.collection("products").createIndex({ sellerId: 1 }),
      db.collection("orders").createIndex({ orderNumber: 1 }, { unique: true }),
      db.collection("orders").createIndex({ idempotencyKey: 1 }, { unique: true, sparse: true }),
      db.collection("orders").createIndex({ createdAt: -1 }),
      // F2: "my orders" lookup by owner, newest first.
      db.collection("orders").createIndex({ userId: 1, createdAt: -1 }),
      db.collection("coupons").createIndex({ code: 1 }, { unique: true }),
    ]);
  } catch (err) {
    console.error("Mongo index setup warning:", err instanceof Error ? err.message : err);
  }
}

async function connectWithRetry(uri: string): Promise<Db> {
  const attempts = Math.min(5, num(process.env.MONGODB_CONNECT_ATTEMPTS, 3));
  const timeoutMs = num(process.env.MONGODB_SERVER_SELECTION_TIMEOUT_MS, 3000);
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    connectAttempts += 1;
    try {
      client = new MongoClient(uri, {
        maxPoolSize: 20,
        serverSelectionTimeoutMS: timeoutMs,
        connectTimeoutMS: timeoutMs,
      });
      await client.connect();
      const db = client.db(process.env.MONGODB_DB || "chahida");
      await db.command({ ping: 1 });
      await ensureIndexes(db);
      lastError = null;
      return db;
    } catch (err) {
      lastErr = err;
      await client?.close().catch(() => {});
      client = null;
      if (attempt < attempts)
        await new Promise((r) => setTimeout(r, Math.min(2000, 250 * 2 ** (attempt - 1))));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function getDb(): Promise<Db | null> {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    if (isDatabaseRequired())
      throw new DatabaseUnavailableError(
        "MONGODB_URI is required in production. Set it in the server env " +
          "(or ALLOW_IN_MEMORY_DB=true for a throwaway preview only).",
      );
    return null; // dev preview: seed/in-memory data
  }
  if (!dbPromise) {
    if (Date.now() < retryAfter)
      throw new DatabaseUnavailableError(
        `MongoDB unavailable (retrying shortly): ${lastError || "connection failed"}`,
      );
    dbPromise = connectWithRetry(uri).catch((err) => {
      dbPromise = null;
      lastError = err instanceof Error ? err.message : String(err);
      retryAfter = Date.now() + num(process.env.MONGODB_RETRY_COOLDOWN_MS, 5000);
      console.error("MongoDB connection failed:", lastError);
      throw new DatabaseUnavailableError(`MongoDB unavailable: ${lastError}`);
    });
  }
  return dbPromise;
}

export interface DatabaseStatus {
  ok: boolean;
  mode: "mongodb" | "in-memory" | "unavailable";
  database: string;
  connectAttempts: number;
  error?: string;
}

/** Real status for /health — pings Mongo instead of trusting env presence. */
export async function databaseStatus(): Promise<DatabaseStatus> {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri && !isDatabaseRequired())
    return {
      ok: true,
      mode: "in-memory",
      database:
        process.env.ALLOW_IN_MEMORY_DB === "true"
          ? "in-memory (preview, ALLOW_IN_MEMORY_DB)"
          : "in-memory (preview)",
      connectAttempts,
    };
  try {
    const db = await getDb();
    if (!db) throw new DatabaseUnavailableError("MongoDB unavailable");
    await Promise.race([
      db.command({ ping: 1 }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("ping timeout")), 3000)),
    ]);
    return { ok: true, mode: "mongodb", database: "mongodb", connectAttempts };
  } catch (err) {
    if (dbPromise) {
      dbPromise = null;
      retryAfter = 0;
      await client?.close().catch(() => {});
      client = null;
    }
    return {
      ok: false,
      mode: "unavailable",
      database: "mongodb (unavailable)",
      connectAttempts,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
