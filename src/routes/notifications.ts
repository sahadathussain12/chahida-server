import { Router } from "express";

const router = Router();

router.get("/", (_req, res) => {
  res.json({
    notifications: [
      {
        id: "w",
        title: "চাহিদায় স্বাগতম 🎉",
        body: "প্রতিদিনের চাহিদা, এক ঠিকানায়।",
        channel: "IN_APP",
        isRead: false,
      },
    ],
  });
});

export default router;
