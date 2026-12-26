import { Router } from "express";
import { listAllOrdersServer, listProducts, listProductsBySeller } from "../lib/store";
import { paginate, parsePagination } from "../lib/pagination";
import { requireSellerOrAdmin } from "./auth";

// Seller dashboard data. A SELLER sees only own products/orders; ADMIN
// sees the whole marketplace so the same dashboard works for support.
// F8: stats aggregate over ALL orders (no 100 cap); list endpoints take
// ?page=&limit= and return pagination meta with the real total.
const router = Router();

async function visibleProducts(req: any) {
  return req.userRole === "ADMIN" ? listProducts() : listProductsBySeller(req.userId);
}

/** Orders containing this seller's products (all orders for ADMIN), newest
 *  first, with items trimmed to the seller's own lines for privacy. */
async function relevantOrders(req: any) {
  const products = await visibleProducts(req);
  const productIds = new Set(products.map((product) => product.id));
  const orders = (await listAllOrdersServer()) as any[];
  const relevant = [];
  for (const order of orders) {
    const ownItems = (order.items || []).filter((item: any) => productIds.has(item.id));
    if (!ownItems.length) continue;
    relevant.push(
      req.userRole === "ADMIN"
        ? order
        : {
            ...order,
            items: ownItems,
            ownTotal: ownItems.reduce(
              (s: number, i: any) => s + (Number(i.qty) || 0) * (Number(i.price) || 0),
              0,
            ),
          },
    );
  }
  return { products, relevant };
}

// GET /api/seller/products?page=1&limit=100
router.get("/products", requireSellerOrAdmin, async (req, res) => {
  const page = parsePagination(req.query as Record<string, unknown>, 100, 100);
  const { items, pagination } = paginate(await visibleProducts(req), page);
  res.json({ products: items, pagination, total: pagination.total });
});

// GET /api/seller/orders?page=1&limit=20 — orders with own products.
router.get("/orders", requireSellerOrAdmin, async (req, res) => {
  const page = parsePagination(req.query as Record<string, unknown>, 20, 100);
  const { relevant } = await relevantOrders(req);
  const { items, pagination } = paginate(relevant, page);
  res.json({ orders: items, pagination, total: pagination.total });
});

// GET /api/seller/stats?page=1&limit=10 — totals over all orders, plus a
// paginated recentOrders page.
router.get("/stats", requireSellerOrAdmin, async (req, res) => {
  const { products, relevant } = await relevantOrders(req);
  let orderCount = 0;
  let unitsSold = 0;
  let revenueEstimate = 0;
  let paidRevenue = 0;

  for (const order of relevant) {
    if (order.orderStatus === "CANCELLED") continue;
    orderCount += 1;
    for (const item of order.items || []) {
      const qty = Number(item.qty) || 0;
      const amount = qty * (Number(item.price) || 0);
      unitsSold += qty;
      revenueEstimate += amount;
      if (order.paymentStatus === "PAID") paidRevenue += amount;
    }
  }

  const page = parsePagination(req.query as Record<string, unknown>, 10, 100);
  const { items, pagination } = paginate(relevant, page);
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
    recentOrders: items,
    pagination,
    total: pagination.total,
  });
});

export default router;
