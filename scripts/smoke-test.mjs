// Smoke test: starts built server on 5055, checks health/products/notifications/analytics-auth.
import { spawn } from "node:child_process";
const p = spawn("node", ["dist/index.js"], { env: { ...process.env, PORT: "5055", MONGODB_URI: "" } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
try {
  await wait(1200);
  for (const [path, want] of [["/health",200],["/api/products",200],["/api/notifications",401],["/api/analytics",401]]) {
    const r = await fetch(`http://localhost:5055${path}`);
    console.log(path, r.status); if (r.status !== want) ok = false;
  }
} finally { p.kill(); }
console.log(ok ? "SMOKE PASS" : "SMOKE FAIL"); process.exit(ok ? 0 : 1);
