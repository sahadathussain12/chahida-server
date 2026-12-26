import { Router } from "express";
import { listNotifications, markNotificationRead } from "../lib/store";
import { requireAuth } from "./auth";

// S5: login required. Customers see only their own notifications; admins
// also see admin alerts (new orders, payments).
const router = Router();
router.get("/", requireAuth, async (req, res) =>
  res.json({ notifications: await listNotifications(req.userId!, req.userRole === "ADMIN") }),
);
router.patch("/:id/read", requireAuth, async (req, res) => {
  const ok = await markNotificationRead(String(req.params.id), req.userId!, req.userRole === "ADMIN");
  res.status(ok ? 200 : 404).json({ ok });
});
export default router;
