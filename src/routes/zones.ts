import { Router } from "express";
import { listZones, createZone, deleteZone } from "../lib/store";
import { requireAdmin } from "./auth";

// Delivery zones — list is public (checkout), add/delete are admin-only.
const router = Router();

// GET /api/zones
router.get("/", async (_req, res) => {
  res.json({ zones: await listZones() });
});

// POST /api/zones (admin)  { name, charge, freeAbove? }
router.post("/", requireAdmin, async (req, res) => {
  if (!req.body?.name) return res.status(400).json({ error: "name required" });
  res.status(201).json({ zone: await createZone(req.body) });
});

// DELETE /api/zones/:id (admin)
router.delete("/:id", requireAdmin, async (req, res) => {
  const ok = await deleteZone(req.params.id);
  if (!ok) return res.status(404).json({ error: "Zone not found" });
  res.json({ ok: true, deleted: req.params.id });
});

export default router;
