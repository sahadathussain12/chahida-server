import { Router } from "express";
import { validateCoupon } from "../data/commerce";
import { listCoupons, findCoupon, createCoupon, deleteCoupon } from "../lib/store";
import { requireAdmin } from "./auth";
import { badRequest, cleanNumber, cleanString } from "../middleware/validate";

const CODE_RE = /^[A-Z0-9-]{3,40}$/;

// Coupons — list/validate are public (checkout), add/delete are admin-only.
const router = Router();

// GET /api/coupons — active coupons for checkout hints / admin list
router.get("/", async (_req, res) => {
  res.json({ coupons: await listCoupons() });
});

// POST /api/coupons/validate  { code, subtotal }
router.post("/validate", async (req, res) => {
  const code = cleanString(req.body?.code, 3, 40)?.toUpperCase();
  const subtotal = cleanNumber(req.body?.subtotal, 0, 100_000_000);
  if (!code || !CODE_RE.test(code))
    return res.status(400).json({ valid: false, error: "Coupon code required" });
  if (subtotal === null) return res.status(400).json({ valid: false, error: "Invalid subtotal" });
  const result = validateCoupon(await findCoupon(code), subtotal);
  return res.status(result.valid ? 200 : 400).json(result);
});

// POST /api/coupons (admin)  { code, type, value, minOrder, expiresAt?, active? }
router.post("/", requireAdmin, async (req, res) => {
  const code = cleanString(req.body?.code, 3, 40)?.toUpperCase();
  const type = req.body?.type;
  const value = cleanNumber(req.body?.value, 0, 1_000_000);
  const minOrder = cleanNumber(req.body?.minOrder ?? 0, 0, 100_000_000);
  if (!code || !CODE_RE.test(code)) return badRequest(res, "code must be 3-40 letters/numbers");
  if (type !== "PERCENT" && type !== "FLAT" && type !== "FREE_DELIVERY")
    return badRequest(res, "type must be PERCENT, FLAT or FREE_DELIVERY");
  if (value === null || minOrder === null) return badRequest(res, "Invalid value/minOrder");
  if (type === "PERCENT" && (value <= 0 || value > 90))
    return badRequest(res, "PERCENT value must be 1-90");
  if (type === "FLAT" && value <= 0) return badRequest(res, "FLAT value must be positive");
  let expiresAt: string | undefined;
  if (req.body?.expiresAt) {
    const when = new Date(String(req.body.expiresAt));
    if (Number.isNaN(when.getTime()) || when.getTime() <= Date.now())
      return badRequest(res, "expiresAt must be a future date");
    expiresAt = when.toISOString();
  }
  res.status(201).json({
    coupon: await createCoupon({
      code,
      type,
      value,
      minOrder,
      expiresAt,
      active: req.body?.active !== false,
      description: cleanString(req.body?.description, 0, 200) || undefined,
    }),
  });
});

// DELETE /api/coupons/:code (admin)
router.delete("/:code", requireAdmin, async (req, res) => {
  const ok = await deleteCoupon(req.params.code);
  if (!ok) return res.status(404).json({ error: "Coupon not found" });
  res.json({ ok: true, deleted: req.params.code.toUpperCase() });
});

export default router;
