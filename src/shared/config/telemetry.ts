import "dotenv/config";
import { register } from "node:module";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";

let sdk: NodeSDK | undefined;
if (process.env.OTEL_ENABLED === "true") {
  register("@opentelemetry/instrumentation/hook.mjs", import.meta.url);
  sdk = new NodeSDK({
    traceExporter: new OTLPTraceExporter(),
    instrumentations: [getNodeAutoInstrumentations({
      "@opentelemetry/instrumentation-fs": { enabled: false },
      "@opentelemetry/instrumentation-redis": { enabled: false },
      "@opentelemetry/instrumentation-mongodb": { enhancedDatabaseReporting: false },
      "@opentelemetry/instrumentation-pg": { enhancedDatabaseReporting: false },
    })],
  });
  sdk.start();
}
export async function stopTelemetry() {
  if (sdk) { const current = sdk; sdk = undefined; await current.shutdown(); }
}
