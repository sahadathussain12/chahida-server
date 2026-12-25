import { Router, Request, Response, NextFunction } from "express";
import crypto from "crypto";
import { hashPassword, verifyPassword, signToken, verifyToken, publicUser, Role } from "../lib/auth";
import { createUser, findUserByEmail, findUserById, ensureSeedAdmin } from "../lib/store";

const router = Router();

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
      userRole?: Role;
    }
  }
}

// Middleware for future protected routes (seller/admin sections).
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const payload = token ? verifyToken(token) : null;
  if (!payload) return res.status(401).json({ error: "Login required" });
  req.userId = payload.sub;
  req.userRole = payload.role;
  next();
}

// Admin-only guard for coupon/zone/product management routes.
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  requireAuth(req, res, () => {
    if (req.userRole !== "ADMIN") return res.status(403).json({ error: "Admin only" });
    next();
  });
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// POST /api/auth/register  { name, email, password, phone?, role?: CUSTOMER|SELLER }
router.post("/register", async (req, res) => {
  await ensureSeedAdmin();
  const { name, email, password, phone, role } = req.body || {};
  if (!name || !email || !password)
    return res.status(400).json({ error: "Name, email and password are required" });
  if (!EMAIL_RE.test(String(email))) return res.status(400).json({ error: "Invalid email" });
  if (String(password).length < 6)
    return res.status(400).json({ error: "Password must be at least 6 characters" });
  // Nobody can self-register as ADMIN. Admin comes from the seed / database only.
  const safeRole: Role = role === "SELLER" ? "SELLER" : "CUSTOMER";

  const cleanEmail = String(email).trim().toLowerCase();
  if (await findUserByEmail(cleanEmail))
    return res.status(409).json({ error: "Email already registered. Please login." });

  const user = await createUser({
    id: `user-${crypto.randomUUID()}`,
    name: String(name).trim(),
    email: cleanEmail,
    phone: phone ? String(phone).trim() : undefined,
    passwordHash: hashPassword(String(password)),
    role: safeRole,
    createdAt: new Date().toISOString(),
  });
  return res.status(201).json({ token: signToken(user), user: publicUser(user) });
});

// POST /api/auth/login  { email, password }
router.post("/login", async (req, res) => {
  await ensureSeedAdmin();
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: "Email and password are required" });
  const user = await findUserByEmail(String(email));
  if (!user || !verifyPassword(String(password), user.passwordHash))
    return res.status(401).json({ error: "Invalid email or password" });
  return res.json({ token: signToken(user), user: publicUser(user) });
});

// GET /api/auth/me  (Authorization: Bearer <token>)
router.get("/me", requireAuth, async (req, res) => {
  const user = await findUserById(req.userId!);
  if (!user) return res.status(404).json({ error: "User not found" });
  return res.json({ user: publicUser(user) });
});

export default router;
