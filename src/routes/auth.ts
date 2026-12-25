import { Router, Request, Response, NextFunction } from "express";
import crypto from "crypto";
import { hashPassword, verifyPassword, signToken, verifyToken, publicUser, Role } from "../lib/auth";
import { createUser, findUserByEmail, findUserById, ensureSeedAdmin } from "../lib/store";
import { badRequest, cleanEmail, cleanPhone, cleanString } from "../middleware/validate";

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

// Middleware for future protected routes (seller/admin sections).
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const payload = token ? verifyToken(token) : null;
  if (!payload) return res.status(401).json({ error: "Login required" });
  req.userId = payload.sub;
  req.userName = payload.name;
  req.userEmail = payload.email;
  req.userRole = payload.role;
  next();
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
router.post("/register", async (req, res) => {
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
    createdAt: new Date().toISOString(),
  });
  return res.status(201).json({ token: signToken(user), user: publicUser(user) });
});

// POST /api/auth/login  { email, password }
router.post("/login", async (req, res) => {
  await ensureSeedAdmin();
  const email = cleanEmail(req.body?.email);
  const password = cleanString(req.body?.password, 1, 128);
  if (!email || !password) return badRequest(res, "Email and password are required");
  const user = await findUserByEmail(email);
  if (!user || !verifyPassword(password, user.passwordHash))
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
