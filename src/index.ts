import "dotenv/config";
import express from "express";
import cors from "cors";
import products from "./routes/products";
import orders from "./routes/orders";
import webhooks from "./routes/webhooks";
import agent from "./routes/agent";
import notifications from "./routes/notifications";
import auth from "./routes/auth";
import coupons from "./routes/coupons";
import zones from "./routes/zones";

// Chahida Server — Express + TypeScript API for chahida-client.
const app = express();
const PORT = Number(process.env.PORT || 5000);

app.use(
  cors({
    origin: (process.env.CLIENT_URL || "http://localhost:3100").split(","),
  }),
);
app.use(express.json());

app.get("/", (_req, res) => res.json({ ok: true, name: "Chahida Server" }));
app.use("/api/products", products);
app.use("/api/orders", orders);
app.use("/api/webhooks", webhooks);
app.use("/api/agent", agent);
app.use("/api/notifications", notifications);
app.use("/api/auth", auth);
app.use("/api/coupons", coupons);
app.use("/api/zones", zones);

app.listen(PORT, () => console.log(`Chahida Server running on http://localhost:${PORT}`));
