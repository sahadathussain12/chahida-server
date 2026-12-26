import { Router } from "express";
import { listReviews, upsertReview, deleteReview } from "../lib/store";
import { getProductById } from "../lib/store";
import { requireAuth } from "./auth";
import { badRequest, cleanNumber, cleanString } from "../middleware/validate";

// Product reviews — list is public, posting needs login (any role),
// one review per user per product (re-posting updates it).
const router = Router();

const summary = (ratings: number[]) => ({
  count: ratings.length,
  average: ratings.length
    ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10
    : 0,
});

// GET /api/reviews/:productId → { reviews, count, average }
router.get("/:productId", async (req, res) => {
  const reviews = await listReviews(req.params.productId);
  res.json({ reviews, ...summary(reviews.map((r) => r.rating)) });
});

// POST /api/reviews/:productId (login) { rating: 1-5, comment }
router.post("/:productId", requireAuth, async (req, res) => {
  const product = await getProductById(req.params.productId);
  if (!product) return res.status(404).json({ error: "Product not found" });
  const rating = cleanNumber(req.body?.rating, 1, 5);
  const comment = cleanString(req.body?.comment, 3, 1000);
  if (rating === null || !Number.isInteger(rating))
    return badRequest(res, "rating must be a whole number 1-5");
  if (!comment) return badRequest(res, "comment must be 3-1000 characters");
  const review = await upsertReview({
    productId: product.id,
    userId: req.userId!,
    userName: req.userName || "Chahida User",
    rating,
    comment,
  });
  const reviews = await listReviews(product.id);
  res.status(201).json({ review, ...summary(reviews.map((r) => r.rating)) });
});

// DELETE /api/reviews/:id (own review, or admin any)
router.delete("/:id", requireAuth, async (req, res) => {
  const ok = await deleteReview(req.params.id, req.userId!, req.userRole === "ADMIN");
  if (!ok) return res.status(404).json({ error: "Review not found" });
  res.json({ ok: true });
});

export default router;
