import "dotenv/config";
import { writeFile } from "node:fs/promises";
await writeFile(new URL("../infrastructure/prometheus/metrics-token", import.meta.url), process.env.METRICS_TOKEN || "local-monitoring-token", { mode: 0o600 });
console.log("Monitoring token file prepared.");
