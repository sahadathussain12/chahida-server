import crypto from "crypto";

// Auth helpers — no extra dependencies.
// Passwords: Node crypto scrypt with a random salt.
// Tokens: standard HS256 JWT signed with JWT_SECRET (dev fallback for preview only).

export type Role = "CUSTOMER" | "SELLER" | "ADMIN";

export interface User {
  id: string;
  name: string;
  email: string;
  phone?: string;
  passwordHash: string;
  googleId?: string;
  /** True only when the email was proven (Google). Email/password signup is unverified. */
  emailVerified?: boolean;
  /** Bumped to invalidate every previously issued token (e.g. Google linking). */
  tokenVersion?: number;
  role: Role;
  defaultZone?: string;
  createdAt: string;
}

export type PublicUser = Omit<User, "passwordHash" | "googleId" | "tokenVersion">;

export function publicUser(user: User): PublicUser {
  const { passwordHash: _hidden, googleId: _googleId, tokenVersion: _tv, ...rest } = user;
  return rest;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [kind, salt, expected] = stored.split(":");
  if (kind !== "scrypt" || !salt || !expected) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expected, "hex");
  return actual.length === expectedBuf.length && crypto.timingSafeEqual(actual, expectedBuf);
}

// Known placeholder values must never sign real tokens.
const WEAK_SECRETS = new Set([
  "chahida-dev-only-secret-change-me",
  "change-me-long-random-secret",
]);

export function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

/** S3: in production the server refuses to run without a real JWT_SECRET. */
export function assertProductionConfig(): void {
  if (!isProduction()) return;
  const value = process.env.JWT_SECRET?.trim() || "";
  if (!value || WEAK_SECRETS.has(value) || value.length < 32)
    throw new Error(
      "JWT_SECRET must be set to a random value of at least 32 characters in production. " +
        "Set it yourself in the server .env / Vercel env — never in chat.",
    );
}

function secret(): string {
  assertProductionConfig();
  // Dev fallback keeps the local preview working without env vars only.
  return process.env.JWT_SECRET?.trim() || "chahida-dev-only-secret-change-me";
}

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

export interface TokenPayload {
  sub: string;
  email: string;
  name: string;
  role: Role;
  /** Token version at issue time; must match the user's current tokenVersion. */
  tv: number;
  iat: number;
  exp: number;
}

export function signToken(user: User): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      tv: user.tokenVersion ?? 0,
      iat: now,
      exp: now + 7 * 24 * 60 * 60, // 7 days
    } satisfies TokenPayload),
  );
  const signature = crypto
    .createHmac("sha256", secret())
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${signature}`;
}

export function verifyToken(token: string): TokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  const expected = crypto
    .createHmac("sha256", secret())
    .update(`${header}.${payload}`)
    .digest("base64url");
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as TokenPayload;
    if (!data.sub || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch {
    return null;
  }
}
