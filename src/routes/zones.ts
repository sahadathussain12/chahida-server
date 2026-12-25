import { Router } from "express";
import { listZones, createZone, deleteZone } from "../lib/store";
import { requireAdmin } from "./auth";
import { badRequest, cleanNumber, cleanString } from "../middleware/validate";

// Delivery zones — list is public (checkout), add/delete are admin-only.
const router = Router();

// GET /api/zones
router.get("/", async (_req, res) => {
  res.json({ zones: await listZones() });
});

// POST /api/zones (admin)  { name, charge, freeAbove? }
router.post("/", requireAdmin, async (req, res) => {
  const name = cleanString(req.body?.name, 2, 80);
  const charge = cleanNumber(req.body?.charge, 0, 100_000);
  const freeAbove =
    req.body?.freeAbove === undefined || req.body?.freeAbove === null
      ? null
      : cleanNumber(req.body.freeAbove, 1, 100_000_000);
  if (!name) return badRequest(res, "name must be 2-80 characters");
  if (charge === null) return badRequest(res, "charge must be 0 or more");
  if (req.body?.freeAbove != null && freeAbove === null)
    return badRequest(res, "freeAbove must be a positive number");
  res.status(201).json({ zone: await createZone({ name, charge, freeAbove }) });
});

// DELETE /api/zones/:id (admin)
router.delete("/:id", requireAdmin, async (req, res) => {
  const ok = await deleteZone(req.params.id);
  if (!ok) return res.status(404).json({ error: "Zone not found" });
  res.json({ ok: true, deleted: req.params.id });
});

export default router;
