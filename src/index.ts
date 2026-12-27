import "dotenv/config";
import express from "express";
import cors from "cors";
import products from "./routes/products";
import orders from "./routes/orders";
import webhooks from "./routes/webhooks";
import agent from "./routes/agent";
import notifications from "./routes/notifications";
import auth from "./routes/auth";
import coupons from "./routes/coupons";
import zones from "./routes/zones";
import tts from "./routes/tts";
import seller from "./routes/seller";
import analytics from "./routes/analytics";
import reviews from "./routes/reviews";
import payments from "./routes/payments";
import { securityHeaders, requestLogger, notFound, errorHandler } from "./middleware/security";
import { assertProductionConfig } from "./lib/auth";
import { globalLimit, agentLimit, ttsLimit } from "./middleware/rate-limit";
import { databaseStatus, getDb, isDatabaseRequired, DatabaseUnavailableError } from "./lib/mongodb";

// Chahida Server — Express + TypeScript API for chahida-client.
assertProductionConfig(); // S3: refuse to start in production without a real JWT_SECRET
const app = express();
const PORT = Number(process.env.PORT || 5000);
const startedAt = Date.now();

app.disable("x-powered-by");
// Behind Vercel/Railway/nginx the real user IP arrives via X-Forwarded-For;
// rate limiting needs it. Only enable when actually behind a trusted proxy.
if (process.env.TRUST_PROXY === "true") app.set("trust proxy", 1);

app.use(securityHeaders);
app.use(requestLogger);

// Strict CORS: only the client origins listed in CLIENT_URL (comma separated).
const allowedOrigins = (process.env.CLIENT_URL || "http://localhost:3100")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
app.use(
  cors({
    origin(origin, callback) {
      // No Origin header = curl / server-to-server (webhooks) — allow.
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      return callback(new Error("Origin not allowed by CORS"));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization"],
    maxAge: 86400,
  }),
);

// Stripe webhook signature needs the exact raw body — parse it before JSON.
app.use("/api/webhooks/stripe", express.raw({ type: "application/json", limit: "100kb" }));
// Small JSON body limit — orders/chat messages are tiny; big bodies are abuse.
app.use(express.json({ limit: "100kb" }));
app.use(globalLimit);

// Health check for uptime monitors / load balancers (no auth, no secrets).
// F7: reports the REAL database state (ping), 503 when Mongo is expected
// but unreachable — never a green lie over silent in-memory data.
const health = async (_req: express.Request, res: express.Response) => {
  const db = await databaseStatus();
  res.status(db.ok ? 200 : 503).json({
    ok: db.ok,
    name: "Chahida Server",
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    database: db.database,
    databaseMode: db.mode,
    connectAttempts: db.connectAttempts,
    // Booleans only — lets Sahadat see which integrations are configured
    // in production without exposing any secret value.
    config: {
      googleLogin: Boolean(process.env.GOOGLE_CLIENT_ID?.trim()),
      stripe: Boolean(process.env.STRIPE_SECRET_KEY?.trim()),
      stripeWebhook: Boolean(process.env.STRIPE_WEBHOOK_SECRET?.trim()),
      email: Boolean(process.env.SMTP_HOST?.trim() || process.env.RESEND_API_KEY?.trim()),
      airtable: Boolean(process.env.AIRTABLE_API_KEY?.trim() && process.env.AIRTABLE_BASE_ID?.trim()),
      aiAgent: Boolean(process.env.AI_API_KEY?.trim()),
    },
    ...(db.error ? { error: db.error } : {}),
  });
};
app.get("/", health);
app.get("/health", health);
app.get("/api/health", health);

// F7 gate: when a database is expected but unreachable, API routes answer
// 503 DATABASE_UNAVAILABLE instead of serving/saving in-memory data.
// (Health above stays reachable so monitors see the real status; TTS
// needs no database and is exempt.)
app.use("/api", async (req, res, next) => {
  if (req.path.startsWith("/tts") || !isDatabaseRequired()) return next();
  try {
    await getDb();
    next();
  } catch (err) {
    if (err instanceof DatabaseUnavailableError)
      return res.status(503).json({ error: "Database unavailable. Please try again shortly.", code: err.code });
    next(err);
  }
});

app.use("/api/products", products);
app.use("/api/orders", orders);
app.use("/api/webhooks", webhooks);
app.use("/api/agent", agentLimit, agent);
app.use("/api/notifications", notifications);
app.use("/api/auth", auth); // F6: strict limit is per-route inside auth.ts
app.use("/api/coupons", coupons);
app.use("/api/zones", zones);
app.use("/api/tts", ttsLimit, tts);
app.use("/api/seller", seller);
app.use("/api/analytics", analytics);
app.use("/api/reviews", reviews);
app.use("/api/payments", payments);

app.use(notFound);
app.use(errorHandler);

// Local/Render/Railway: listen. Vercel: api/index.ts imports the app instead.
if (require.main === module)
  app.listen(PORT, () => console.log(`Chahida Server running on http://localhost:${PORT}`));
export default app;
