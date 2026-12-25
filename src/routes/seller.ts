import { Router } from "express";
import { listOrdersServer, listProducts, listProductsBySeller } from "../lib/store";
import { requireSellerOrAdmin } from "./auth";

// Seller dashboard data. A SELLER sees only own products/orders; ADMIN
// sees the whole marketplace so the same dashboard works for support.
const router = Router();

async function visibleProducts(req: any) {
  return req.userRole === "ADMIN" ? listProducts() : listProductsBySeller(req.userId);
}

// GET /api/seller/products
router.get("/products", requireSellerOrAdmin, async (req, res) => {
  res.json({ products: await visibleProducts(req) });
});

// GET /api/seller/stats
router.get("/stats", requireSellerOrAdmin, async (req, res) => {
  const products = await visibleProducts(req);
  const productIds = new Set(products.map((product) => product.id));
  const orders = (await listOrdersServer()) as any[];

  let orderCount = 0;
  let unitsSold = 0;
  let revenueEstimate = 0;
  let paidRevenue = 0;

  for (const order of orders) {
    const ownItems = (order.items || []).filter((item: any) => productIds.has(item.id));
    if (!ownItems.length || order.orderStatus === "CANCELLED") continue;

    orderCount += 1;
    for (const item of ownItems) {
      const qty = Number(item.qty) || 0;
      const amount = qty * (Number(item.price) || 0);
      unitsSold += qty;
      revenueEstimate += amount;
      if (order.paymentStatus === "PAID") paidRevenue += amount;
    }
  }

  res.json({
    stats: {
      productCount: products.length,
      totalStock: products.reduce((sum, product) => sum + product.stock, 0),
      lowStockCount: products.filter((product) => product.stock < 20).length,
      orderCount,
      unitsSold,
      revenueEstimate,
      paidRevenue,
    },
  });
});

export default router;
