import { Router } from "express";
import { listAllOrdersServer, listOrdersServer, listProducts, countUsers } from "../lib/store";
import { parsePagination } from "../lib/pagination";
import { requireAdmin } from "./auth";
// Admin analytics from real orders/products/users (no fake numbers).
// F8: totals aggregate over ALL orders (batched cursor scan, no 100 cap);
// ?page=&limit= paginates the recentOrders list that rides along.
const router = Router();
router.get("/", requireAdmin, async (req, res) => {
  const orders = (await listAllOrdersServer()) as any[];
  const products = await listProducts();
  const live = orders.filter((o) => o.orderStatus !== "CANCELLED");
  const byStatus: Record<string, number> = {};
  const byCategory: Record<string, number> = {};
  for (const o of orders) byStatus[o.orderStatus || "PENDING"] = (byStatus[o.orderStatus || "PENDING"] || 0) + 1;
  for (const p of products) byCategory[p.category] = (byCategory[p.category] || 0) + 1;
  const page = parsePagination(req.query as Record<string, unknown>, 10, 100);
  const recent = await listOrdersServer(page);
  res.json({
    analytics: {
      orderCount: orders.length,
      revenue: live.reduce((s, o) => s + (Number(o.totalAmount) || 0), 0),
      paidRevenue: live.filter((o) => o.paymentStatus === "PAID").reduce((s, o) => s + (Number(o.totalAmount) || 0), 0),
      productCount: products.length,
      lowStockCount: products.filter((p) => p.stock < 20).length,
      userCount: await countUsers(),
      byStatus, byCategory,
    },
    recentOrders: recent.orders,
    pagination: recent.pagination,
    total: recent.pagination.total,
  });
});
export default router;
