import { Router } from "express";
import { agentReply } from "../lib/agent";

// Chahida Sahay API. Rule-based today; set AI_API_KEY later for LLM.
const router = Router();

router.post("/", (req, res) => {
  const { message, orders } = req.body || {};
  if (!message) return res.status(400).json({ error: "message required" });
  res.json(agentReply(String(message), Array.isArray(orders) ? orders : []));
});

export default router;
