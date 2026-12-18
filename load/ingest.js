import http from "k6/http";
import { check } from "k6";

export const options = {
  scenarios: {
    telemetry: {
      executor: "constant-arrival-rate", rate: Number(__ENV.EVENT_RATE || 50), timeUnit: "1s",
      duration: __ENV.DURATION || "10s", preAllocatedVUs: 20, maxVUs: 200,
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"], http_req_duration: ["p(95)<500"], checks: ["rate>0.99"], dropped_iterations: ["count==0"],
  },
};
export default function () {
  const response = http.post(__ENV.INGEST_URL, JSON.stringify({
    eventId: `load_${__ENV.RUN_ID || "manual"}_${__VU}_${__ITER}`, method: "GET", path: "/load/:id", statusCode: 200, durationMs: 42,
    tags: { service: "load-test" },
  }), { headers: { "content-type": "application/json", "x-api-key": __ENV.API_KEY }, timeout: "10s" });
  check(response, { "accepted after broker confirmation": result => result.status === 202 });
}
