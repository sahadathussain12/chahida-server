import { Router } from "express";
import { listNotifications, markNotificationRead } from "../lib/store";
const router = Router();
router.get("/", async (_req, res) => res.json({ notifications: await listNotifications() }));
router.patch("/:id/read", async (req, res) => {
  const ok = await markNotificationRead(String(req.params.id));
  res.status(ok ? 200 : 404).json({ ok });
});
export default router;
