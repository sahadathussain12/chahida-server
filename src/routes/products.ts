import { Router } from "express";
import { CATEGORIES, Product } from "../data/products";
import {
  listProducts,
  createProduct,
  updateProduct,
  deleteProduct,
  getProductById,
  OFFICIAL_SELLER_ID,
  OFFICIAL_SELLER_NAME,
} from "../lib/store";
import { cacheGet, cacheSet, cacheClear } from "../lib/cache";
import { requireSellerOrAdmin } from "./auth";
import { paginate, parsePagination } from "../lib/pagination";
import { badRequest, cleanInt, cleanNumber, cleanString, cleanUrl } from "../middleware/validate";

// Products — list is public + cached (5000 shoppers, one DB read per minute).
// SELLER can create and edit/delete only own products; ADMIN can manage all.
const router = Router();
const CATEGORY_IDS = new Set(CATEGORIES.map((c) => c.id));

router.get("/", async (req, res) => {
  const category = typeof req.query.category === "string" ? req.query.category : undefined;
  if (category && !CATEGORY_IDS.has(category)) return badRequest(res, "Unknown category");

  const key = `products:${category || "all"}`;
  const cached = cacheGet<Product[]>(key);
  res.setHeader("Cache-Control", "public, max-age=60, s-maxage=60, stale-while-revalidate=120");
  res.setHeader("X-Cache", cached ? "HIT" : "MISS");
  // F1: listProducts merges Mongo rows (seller/admin products, edits,
  // tombstones, live stock) over the seed catalog — the API always serves
  // DB/seller products, never seed-only data.
  const all = cached ?? (await listProducts(category));
  if (!cached) cacheSet(key, all);
  // F8: ?page=&limit= paginates; without them the full list is returned
  // (existing clients), always with the real total.
  if (req.query.page !== undefined || req.query.limit !== undefined) {
    const page = parsePagination(req.query as Record<string, unknown>, 20, 100);
    const { items, pagination } = paginate(all, page);
    return res.json({ products: items, categories: CATEGORIES, pagination, total: pagination.total });
  }
  res.json({ products: all, categories: CATEGORIES, total: all.length });
});

/** Validate a product body. Returns clean fields or an error message. */
function validateProduct(body: any, partial: boolean): { data?: Partial<Product>; error?: string } {
  const data: Partial<Product> = {};
  const has = (k: string) => body?.[k] !== undefined;

  if (!partial || has("title")) {
    const title = cleanString(body?.title, 2, 160);
    if (!title) return { error: "title must be 2-160 characters" };
    data.title = title;
  }
  if (!partial || has("price")) {
    const price = cleanNumber(body?.price, 1, 10_000_000);
    if (price === null) return { error: "price must be a positive number" };
    data.price = price;
  }
  if (has("discountPrice") && body.discountPrice !== null && body.discountPrice !== "") {
    const discount = cleanNumber(body.discountPrice, 1, 10_000_000);
    if (discount === null) return { error: "discountPrice must be a positive number" };
    if (data.price !== undefined && discount >= data.price)
      return { error: "discountPrice must be lower than price" };
    data.discountPrice = discount;
  }
  if (has("stock")) {
    const stock = cleanInt(body.stock, 0, 1_000_000);
    if (stock === null) return { error: "stock must be a whole number, 0 or more" };
    data.stock = stock;
  }
  if (has("warrantyMonths")) {
    const warranty = cleanInt(body.warrantyMonths, 0, 120);
    if (warranty === null) return { error: "warrantyMonths must be 0-120" };
    data.warrantyMonths = warranty;
  }
  if (has("rating")) {
    const rating = cleanNumber(body.rating, 0, 5);
    if (rating === null) return { error: "rating must be 0-5" };
    data.rating = rating;
  }
  if (has("category")) {
    if (!CATEGORY_IDS.has(body.category)) return { error: "Unknown category" };
    data.category = body.category;
  }
  if (has("image") && body.image !== "") {
    const image = cleanUrl(body.image);
    if (!image) return { error: "image must be an http(s) URL" };
    data.image = image;
  }
  for (const field of ["bn", "desc", "emoji"] as const) {
    if (has(field)) {
      const value = cleanString(body[field], 0, field === "desc" ? 2000 : 160);
      if (value === null) return { error: `${field} is too long` };
      data[field] = value;
    }
  }
  if (has("tags")) {
    if (!Array.isArray(body.tags) || body.tags.length > 20)
      return { error: "tags must be a list of at most 20 words" };
    const tags = body.tags.map((t: unknown) => cleanString(t, 1, 40));
    if (tags.some((t: string | null) => t === null)) return { error: "each tag must be 1-40 characters" };
    data.tags = tags as string[];
  }
  return { data };
}

router.post("/", requireSellerOrAdmin, async (req, res) => {
  const { data, error } = validateProduct(req.body || {}, false);
  if (error || !data) return badRequest(res, error || "Invalid product");

  // The server stamps ownership. A seller cannot create a product in
  // another seller's (or Chahida Official's) name by sending sellerId.
  const seller =
    req.userRole === "SELLER"
      ? { sellerId: req.userId!, sellerName: req.userName || "Chahida Seller" }
      : { sellerId: OFFICIAL_SELLER_ID, sellerName: OFFICIAL_SELLER_NAME };
  const product = await createProduct({ ...data, ...seller });
  cacheClear();
  res.status(201).json({ product });
});

async function canManageProduct(req: any, res: any, id: string) {
  const product = await getProductById(id);
  if (!product) {
    res.status(404).json({ error: "Product not found" });
    return null;
  }
  if (req.userRole === "SELLER" && product.sellerId !== req.userId) {
    res.status(403).json({ error: "You can edit or delete only your own products" });
    return null;
  }
  return product;
}

router.put("/:id", requireSellerOrAdmin, async (req, res) => {
  const id = cleanString(req.params.id, 1, 100);
  if (!id) return badRequest(res, "Invalid product id");
  if (!(await canManageProduct(req, res, id))) return;
  const { data, error } = validateProduct(req.body || {}, true);
  if (error || !data) return badRequest(res, error || "Invalid product");
  const product = await updateProduct(id, data);
  if (!product) return res.status(404).json({ error: "Product not found" });
  cacheClear();
  res.json({ ok: true, product });
});

router.delete("/:id", requireSellerOrAdmin, async (req, res) => {
  const id = cleanString(req.params.id, 1, 100);
  if (!id) return badRequest(res, "Invalid product id");
  if (!(await canManageProduct(req, res, id))) return;
  const ok = await deleteProduct(id);
  if (!ok) return res.status(404).json({ error: "Product not found" });
  cacheClear();
  res.json({ ok: true, deleted: id });
});

export default router;
