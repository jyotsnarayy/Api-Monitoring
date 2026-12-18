import mongoose from "mongoose";
const schema = new mongoose.Schema({
  clientId: { type: mongoose.Schema.Types.ObjectId, ref: "Client", required: true },
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: "Project", required: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  name: { type: String, required: true, maxlength: 100 },
  metric: { type: String, required: true, enum: ["error_rate", "average_latency", "p95_latency", "request_count"] },
  operator: { type: String, required: true, enum: ["gt", "lt"] },
  threshold: { type: Number, required: true, min: 0 },
  durationMinutes: { type: Number, default: 5, min: 1, max: 30 },
  minRequests: { type: Number, default: 10, min: 1 },
  environment: String, endpoint: String, method: String,
  enabled: { type: Boolean, default: true },
  condition: { type: Boolean, default: false },
  evaluatedThrough: { type: Date, default: null },
  activeIncidentId: { type: mongoose.Schema.Types.ObjectId, default: null },
  evaluationOwner: String,
  leaseUntil: { type: Date, default: () => new Date(0) },
}, { timestamps: true, collection: "alert_rules" });
schema.index({ clientId: 1, projectId: 1, createdAt: -1 });
export default mongoose.model("AlertRule", schema);
