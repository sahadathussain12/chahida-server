import { NextFunction, Request, Response } from "express";

// ─────────────────────────────────────────────────────────────────────────────
// Simple in-memory rate limiter (per IP, fixed window).
//
// Good enough for one server instance / preview. PRODUCTION NOTE: when the
// server runs on multiple instances (needed for ~5000 concurrent users),
// move the counters to Redis so all instances share one limit — the
// middleware shape stays the same, only the store changes.
// ─────────────────────────────────────────────────────────────────────────────

type Bucket = { count: number; resetAt: number };

export function rateLimit(options: { windowMs: number; max: number; name: string }) {
  const buckets = new Map<string, Bucket>();

  // Drop expired buckets so memory does not grow forever.
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
  }, options.windowMs);
  timer.unref?.();

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = req.ip || req.socket.remoteAddress || "unknown";
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;

    const remaining = Math.max(0, options.max - bucket.count);
    res.setHeader("RateLimit-Limit", String(options.max));
    res.setHeader("RateLimit-Remaining", String(remaining));
    res.setHeader("RateLimit-Reset", String(Math.ceil((bucket.resetAt - now) / 1000)));

    if (bucket.count > options.max) {
      res.setHeader("Retry-After", String(Math.ceil((bucket.resetAt - now) / 1000)));
      return res.status(429).json({
        error: "Too many requests. Please wait a little and try again.",
        limit: options.name,
      });
    }
    next();
  };
}

// Limits can be tuned from .env without code changes.
const num = (value: string | undefined, fallback: number) =>
  Number(value) > 0 ? Number(value) : fallback;

/** Whole API: generous, mainly stops floods/bots. */
export const globalLimit = rateLimit({
  name: "global",
  windowMs: 60_000,
  max: num(process.env.RATE_LIMIT_GLOBAL_PER_MIN, 600),
});

/** Login/register: strict, slows password guessing. */
export const authLimit = rateLimit({
  name: "auth",
  windowMs: 15 * 60_000,
  max: num(process.env.RATE_LIMIT_AUTH_PER_15MIN, 30),
});

/** AI chat: protects LLM cost + CPU. */
export const agentLimit = rateLimit({
  name: "agent",
  windowMs: 60_000,
  max: num(process.env.RATE_LIMIT_AGENT_PER_MIN, 30),
});

/** TTS voice: synthesis is heavier, keep it modest (cache helps repeats). */
export const ttsLimit = rateLimit({
  name: "tts",
  windowMs: 60_000,
  max: num(process.env.RATE_LIMIT_TTS_PER_MIN, 60),
});
