import { MongoClient, Db } from "mongodb";
// Singleton native-driver connection. Returns null when MONGODB_URI is not set,
// so the preview runs fully on seed/in-memory data without env vars.
let client: MongoClient | null = null;
let dbPromise: Promise<Db | null> | null = null;
export async function getDb(): Promise<Db | null> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  if (!dbPromise) {
    dbPromise = (async () => {
      client = new MongoClient(uri);
      await client.connect();
      return client.db(process.env.MONGODB_DB || "chahida");
    })().catch(() => null);
  }
  return dbPromise;
}
