import { Router, Request, Response, NextFunction } from "express";
import crypto from "crypto";
import { hashPassword, verifyPassword, signToken, verifyToken, publicUser, Role } from "../lib/auth";
import {
  createUser,
  findUserByEmail,
  findUserByGoogleId,
  findUserById,
  linkGoogleId,
  ensureSeedAdmin,
} from "../lib/store";
import { badRequest, cleanEmail, cleanPhone, cleanString } from "../middleware/validate";
import { authLimit } from "../middleware/rate-limit";

// F6: the strict auth rate limit guards only credential endpoints
// (register/login/google). GET /me is a normal authenticated read and
// must not burn the login budget — it stays under the global limit only.

const router = Router();

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
      userName?: string;
      userEmail?: string;
      userRole?: Role;
    }
  }
}

// Protected routes. The token is checked against the stored user so a
// bumped tokenVersion (S7 Google linking) or a role change takes effect
// immediately instead of waiting for the 7-day token expiry.
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const payload = token ? verifyToken(token) : null;
  if (!payload) return res.status(401).json({ error: "Login required" });
  const user = await findUserById(payload.sub).catch(() => null);
  if (!user || (payload.tv ?? 0) !== (user.tokenVersion ?? 0))
    return res.status(401).json({ error: "Session expired, please login again" });
  req.userId = user.id;
  req.userName = user.name;
  req.userEmail = user.email;
  req.userRole = user.role;
  next();
}

/** Like requireAuth, but guests pass. A present-but-invalid token is rejected. */
export async function optionalAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.headers.authorization) return next();
  return requireAuth(req, res, next);
}

// Admin-only guard for coupon/zone/order management routes.
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  requireAuth(req, res, () => {
    if (req.userRole !== "ADMIN") return res.status(403).json({ error: "Admin only" });
    next();
  });
}

// Seller dashboard guard. ADMIN can also open it and manage every product.
export function requireSellerOrAdmin(req: Request, res: Response, next: NextFunction) {
  requireAuth(req, res, () => {
    if (req.userRole !== "SELLER" && req.userRole !== "ADMIN")
      return res.status(403).json({ error: "Seller or admin only" });
    next();
  });
}

// POST /api/auth/register  { name, email, password, phone?, role?: CUSTOMER|SELLER }
router.post("/register", authLimit, async (req, res) => {
  await ensureSeedAdmin();
  const { role } = req.body || {};
  const name = cleanString(req.body?.name, 2, 80);
  const email = cleanEmail(req.body?.email);
  const password = cleanString(req.body?.password, 6, 128);
  const phone = req.body?.phone ? cleanPhone(req.body.phone) : undefined;
  if (!name) return badRequest(res, "Name must be 2-80 characters");
  if (!email) return badRequest(res, "Invalid email");
  if (!password) return badRequest(res, "Password must be 6-128 characters");
  if (req.body?.phone && !phone) return badRequest(res, "Valid Bangladeshi mobile number is required");
  // Nobody can self-register as ADMIN. Admin comes from the seed / database only.
  const safeRole: Role = role === "SELLER" ? "SELLER" : "CUSTOMER";

  if (await findUserByEmail(email))
    return res.status(409).json({ error: "Email already registered. Please login." });

  const user = await createUser({
    id: `user-${crypto.randomUUID()}`,
    name,
    email,
    phone: phone || undefined,
    passwordHash: hashPassword(password),
    role: safeRole,
    emailVerified: false, // signup does not prove email ownership (S7)
    tokenVersion: 0,
    createdAt: new Date().toISOString(),
  });
  return res.status(201).json({ token: signToken(user), user: publicUser(user) });
});

// POST /api/auth/login  { email, password }
router.post("/login", authLimit, async (req, res) => {
  await ensureSeedAdmin();
  const email = cleanEmail(req.body?.email);
  const password = cleanString(req.body?.password, 1, 128);
  if (!email || !password) return badRequest(res, "Email and password are required");
  const user = await findUserByEmail(email);
  if (!user || !verifyPassword(password, user.passwordHash))
    return res.status(401).json({ error: "Invalid email or password" });
  return res.json({ token: signToken(user), user: publicUser(user) });
});

interface GoogleTokenInfo {
  aud?: string;
  iss?: string;
  exp?: string;
  sub?: string;
  email?: string;
  email_verified?: string | boolean;
  name?: string;
}

// Google login (env-ready). Sahadat sets these himself, never in chat:
//   server .env : GOOGLE_CLIENT_ID (+ CLIENT_URL)
//   client env  : NEXT_PUBLIC_GOOGLE_CLIENT_ID (same client ID value)
// The web client uses Google Identity Services: POST /api/auth/google with
// the ID token, verified below by audience — NO client secret needed.
// Google Cloud Console (OAuth 2.0 Web client) must list:
//   Authorized JavaScript origin : http://localhost:3100  (+ deployed client)
// The redirect flow (GET /google + /google/callback) is kept as an
// alternative; only it needs GOOGLE_CLIENT_SECRET + GOOGLE_REDIRECT_URI
// and Authorized redirect URI http://localhost:5000/api/auth/google/callback.
interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  clientUrl: string;
}

function googleConfig(): GoogleConfig | null {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    redirectUri:
      process.env.GOOGLE_REDIRECT_URI?.trim() ||
      "http://localhost:5000/api/auth/google/callback",
    clientUrl: (process.env.CLIENT_URL || "http://localhost:3100")
      .split(",")[0]
      .trim()
      .replace(/\/$/, ""),
  };
}

// Verify a Google ID token with Google and check it was issued for THIS app
// (audience = GOOGLE_CLIENT_ID), is unexpired, and the email is verified.
async function verifyGoogleIdToken(
  credential: string,
  clientId: string,
): Promise<GoogleTokenInfo | null> {
  let info: GoogleTokenInfo;
  try {
    const verifyRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`,
      { signal: AbortSignal.timeout(8000) },
    );
    if (!verifyRes.ok) return null;
    info = (await verifyRes.json()) as GoogleTokenInfo;
  } catch {
    return null;
  }
  const email = info.email ? cleanEmail(info.email) : null;
  const emailVerified = info.email_verified === true || info.email_verified === "true";
  const expiresAt = Number(info.exp || 0);
  if (
    info.aud !== clientId ||
    (info.iss !== "accounts.google.com" && info.iss !== "https://accounts.google.com") ||
    !info.sub ||
    !email ||
    !emailVerified ||
    !expiresAt ||
    expiresAt * 1000 <= Date.now()
  )
    return null;
  return { ...info, email };
}

// Find/link/create the Chahida user for a verified Google profile.
// New Google users always start as CUSTOMER; an existing account with the
// same verified email is linked and keeps its role (a seller stays a seller).
export async function loginWithGoogleProfile(info: GoogleTokenInfo) {
  await ensureSeedAdmin();
  let user = await findUserByGoogleId(info.sub!);
  if (!user) {
    const existing = await findUserByEmail(info.email!);
    user = existing ? await linkGoogleId(existing.id, info.sub!) : null;
  }
  if (!user) {
    user = await createUser({
      id: `user-${crypto.randomUUID()}`,
      name: cleanString(info.name, 2, 80) || info.email!.split("@")[0],
      email: info.email!,
      // Random unusable password: Google users log in with Google only,
      // unless they later set a password through a future reset flow.
      passwordHash: hashPassword(crypto.randomBytes(32).toString("hex")),
      googleId: info.sub,
      role: "CUSTOMER",
      emailVerified: true,
      tokenVersion: 0,
      createdAt: new Date().toISOString(),
    });
  }
  return user;
}

// POST /api/auth/google  { credential: "<Google ID token from GIS>" }
// Kept for Google Identity Services clients; the web client uses the
// redirect flow below (GET /google -> Google -> GET /google/callback).
router.post("/google", authLimit, async (req, res) => {
  // ID-token verification needs only the client ID, no secret.
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  if (!clientId)
    return res.status(503).json({
      error:
        "Google login is not configured yet. Set GOOGLE_CLIENT_ID on the server and NEXT_PUBLIC_GOOGLE_CLIENT_ID on the client.",
    });
  const config = { clientId };

  const credential = cleanString(req.body?.credential, 20, 4096);
  if (!credential) return badRequest(res, "Google credential is required");

  const info = await verifyGoogleIdToken(credential, config.clientId);
  if (!info) return res.status(401).json({ error: "Invalid Google credential" });

  const user = await loginWithGoogleProfile(info);
  if (!user)
    return res.status(409).json({ error: "This email is linked to a different Google account" });
  return res.json({ token: signToken(user), user: publicUser(user) });
});

const STATE_COOKIE = "chahida_oauth_state";

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

// GET /api/auth/google — start the OAuth redirect flow.
// The client button links here only when NEXT_PUBLIC_GOOGLE_CLIENT_ID is set;
// without server env this honestly bounces back to /login with an error flag.
router.get("/google", authLimit, (req, res) => {
  const config = googleConfig();
  const clientUrl = (process.env.CLIENT_URL || "http://localhost:3100")
    .split(",")[0]
    .trim()
    .replace(/\/$/, "");
  if (!config) return res.redirect(`${clientUrl}/login?error=google_not_configured`);

  const state = crypto.randomBytes(24).toString("hex");
  res.cookie(STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.redirectUri.startsWith("https://"),
    path: "/api/auth",
    maxAge: 10 * 60 * 1000,
  });
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  });
  return res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

// GET /api/auth/google/callback?code=...&state=...
// Google redirects here after consent. Exchange the code server-side
// (client secret never leaves the server), verify the ID token, then send
// the browser to the client with our JWT in the URL fragment (#token=...),
// which is never sent to servers or written to access logs.
router.get("/google/callback", authLimit, async (req, res) => {
  const config = googleConfig();
  const clientUrl = config
    ? config.clientUrl
    : (process.env.CLIENT_URL || "http://localhost:3100").split(",")[0].trim().replace(/\/$/, "");
  const fail = (reason: string) =>
    res.redirect(`${clientUrl}/login?error=${reason}`);

  if (!config) return fail("google_not_configured");
  if (typeof req.query.error === "string") return fail("google_cancelled");

  const code = cleanString(req.query.code, 10, 2048);
  const state = cleanString(req.query.state, 10, 128);
  const expectedState = readCookie(req, STATE_COOKIE);
  res.clearCookie(STATE_COOKIE, { path: "/api/auth" });
  if (!code || !state || !expectedState || state !== expectedState)
    return fail("google_failed");

  let idToken: string | undefined;
  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
        grant_type: "authorization_code",
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!tokenRes.ok) return fail("google_failed");
    const tokens = (await tokenRes.json()) as { id_token?: string };
    idToken = tokens.id_token;
  } catch {
    return fail("google_failed");
  }
  if (!idToken) return fail("google_failed");

  const info = await verifyGoogleIdToken(idToken, config.clientId);
  if (!info) return fail("google_failed");

  const user = await loginWithGoogleProfile(info);
  if (!user) return fail("google_failed");
  return res.redirect(
    `${config.clientUrl}/auth/callback#token=${encodeURIComponent(signToken(user))}`,
  );
});

// GET /api/auth/me  (Authorization: Bearer <token>)
router.get("/me", requireAuth, async (req, res) => {
  const user = await findUserById(req.userId!);
  if (!user) return res.status(404).json({ error: "User not found" });
  return res.json({ user: publicUser(user) });
});

export default router;
