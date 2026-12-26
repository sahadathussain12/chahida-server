import crypto from "crypto";
import { NextFunction, Request, Response } from "express";

// ─────────────────────────────────────────────────────────────────────────────
// Security + observability middleware (no extra dependency needed).
// - Security headers on every response (helmet-style basics for a JSON API)
// - X-Request-Id on every request/response, one log line per request
// - 404 + error handler that never leaks stack traces to clients
// ─────────────────────────────────────────────────────────────────────────────

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}

export function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Resource-Policy", "same-site");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  // API serves JSON only — nothing here should ever execute as a page.
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
}

export function requestLogger(req: Request, res: Response, next: NextFunction) {
  const incoming = req.headers["x-request-id"];
  req.requestId =
    typeof incoming === "string" && /^[A-Za-z0-9-]{8,64}$/.test(incoming)
      ? incoming
      : crypto.randomUUID();
  res.setHeader("X-Request-Id", req.requestId);
  const started = Date.now();
  res.on("finish", () => {
    // Method/path/status/time only — never log bodies, tokens or passwords.
    console.log(
      `${req.requestId} ${req.method} ${req.originalUrl.split("?")[0]} ${res.statusCode} ${Date.now() - started}ms`,
    );
  });
  next();
}

export function notFound(_req: Request, res: Response) {
  res.status(404).json({ error: "Not found" });
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  let status =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status: unknown }).status) || 500
      : 500;
  if (err instanceof Error && err.message.includes("CORS")) status = 403;
  // Full error stays in server logs; client only sees a safe message.
  console.error(`${req.requestId || "-"} error:`, err instanceof Error ? err.message : err);
  if (res.headersSent) return;
  const code = (err as { code?: string } | null)?.code;
  res.status(status).json({
    error:
      code === "DATABASE_UNAVAILABLE"
        ? "Database unavailable. Please try again shortly."
        : status === 413
          ? "Request body too large"
          : status < 500
            ? "Bad request"
            : "Server error",
    ...(code ? { code } : {}),
    requestId: req.requestId,
  });
}
