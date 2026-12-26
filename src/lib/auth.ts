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
  role: Role;
  defaultZone?: string;
  createdAt: string;
}

export type PublicUser = Omit<User, "passwordHash" | "googleId">;

export function publicUser(user: User): PublicUser {
  const { passwordHash: _hidden, googleId: _googleId, ...rest } = user;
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

function secret(): string {
  // Dev fallback keeps the preview working without env vars.
  // In production JWT_SECRET must be set by Sahadat himself in .env / Vercel.
  return process.env.JWT_SECRET || "chahida-dev-only-secret-change-me";
}

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

export interface TokenPayload {
  sub: string;
  email: string;
  name: string;
  role: Role;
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
