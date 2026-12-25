import { Router } from "express";
import { validateCoupon } from "../data/commerce";
import { listCoupons, findCoupon, createCoupon, deleteCoupon } from "../lib/store";
import { requireAdmin } from "./auth";

// Coupons — list/validate are public (checkout), add/delete are admin-only.
const router = Router();

// GET /api/coupons — active coupons for checkout hints / admin list
router.get("/", async (_req, res) => {
  res.json({ coupons: await listCoupons() });
});

// POST /api/coupons/validate  { code, subtotal }
router.post("/validate", async (req, res) => {
  const code = String(req.body?.code || "");
  const subtotal = Number(req.body?.subtotal) || 0;
  if (!code) return res.status(400).json({ valid: false, error: "Coupon code required" });
  const result = validateCoupon(await findCoupon(code), subtotal);
  return res.status(result.valid ? 200 : 400).json(result);
});

// POST /api/coupons (admin)  { code, type, value, minOrder, expiresAt?, active? }
router.post("/", requireAdmin, async (req, res) => {
  if (!req.body?.code) return res.status(400).json({ error: "code required" });
  res.status(201).json({ coupon: await createCoupon(req.body) });
});

// DELETE /api/coupons/:code (admin)
router.delete("/:code", requireAdmin, async (req, res) => {
  const ok = await deleteCoupon(req.params.code);
  if (!ok) return res.status(404).json({ error: "Coupon not found" });
  res.json({ ok: true, deleted: req.params.code.toUpperCase() });
});

export default router;
