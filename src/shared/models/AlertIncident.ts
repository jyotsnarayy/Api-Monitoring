import mongoose from "mongoose";
const schema = new mongoose.Schema({
  clientId: { type: mongoose.Schema.Types.ObjectId, required: true },
  projectId: { type: mongoose.Schema.Types.ObjectId, required: true },
  ruleId: { type: mongoose.Schema.Types.ObjectId, ref: "AlertRule", required: true },
  name: { type: String, required: true }, metric: String, operator: String, threshold: Number,
  observedValue: Number,
  status: { type: String, enum: ["open", "resolved"], default: "open" },
  firedAt: { type: Date, required: true }, resolvedAt: Date,
  windowStart: Date, windowEnd: Date, expiresAt: Date,
}, { timestamps: true, collection: "alert_incidents" });
schema.index({ clientId: 1, projectId: 1, firedAt: -1 });
schema.index({ clientId: 1, ruleId: 1 }, { unique: true, partialFilterExpression: { status: "open" } });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export default mongoose.model("AlertIncident", schema);
