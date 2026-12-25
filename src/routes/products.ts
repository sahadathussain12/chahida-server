import { Router } from "express";
import { CATEGORIES } from "../data/products";
import { listProducts, createProduct, updateProduct, deleteProduct } from "../lib/store";

// Product CRUD — admin edit/delete uses PUT /:id and DELETE /:id.
const router = Router();

router.get("/", async (req, res) => {
  const category = typeof req.query.category === "string" ? req.query.category : undefined;
  res.json({ products: await listProducts(category), categories: CATEGORIES });
});

router.post("/", async (req, res) => {
  if (!req.body?.title) return res.status(400).json({ error: "title required" });
  res.status(201).json({ product: await createProduct(req.body) });
});

router.put("/:id", async (req, res) => {
  const product = await updateProduct(req.params.id, req.body || {});
  if (!product) return res.status(404).json({ error: "Product not found" });
  res.json({ ok: true, product });
});

router.delete("/:id", async (req, res) => {
  const ok = await deleteProduct(req.params.id);
  if (!ok) return res.status(404).json({ error: "Product not found" });
  res.json({ ok: true, deleted: req.params.id });
});

export default router;
