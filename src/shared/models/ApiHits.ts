import mongoose from "mongoose";

const apiHitSchema = new mongoose.Schema(
  {
    aggregatedAt: { type: Date, default: null },
    eventId: { type: String, required: true },
    eventVersion: { type: Number, required: true, enum: [1] },
    timestamp: { type: Date, required: true },
    receivedAt: { type: Date, required: true },
    clientId: { type: mongoose.Schema.Types.ObjectId, ref: "Client", required: true },
    projectId: { type: mongoose.Schema.Types.ObjectId, ref: "Project", required: true },
    apiKeyId: { type: mongoose.Schema.Types.ObjectId, ref: "ApiKey", required: true },
    serviceName: { type: String, required: true },
    endpoint: { type: String, required: true },
    method: { type: String, required: true, enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"] },
    statusCode: { type: Number, required: true, min: 100, max: 599 },
    latencyMs: { type: Number, required: true, min: 0 },
    environment: { type: String, required: true, enum: ["production", "staging", "development", "testing"] },
    sampleRate: { type: Number, required: true, min: Number.MIN_VALUE, max: 1 },
    requestSize: { type: Number, min: 0 },
    responseSize: { type: Number, min: 0 },
    traceId: String,
    tags: { type: Map, of: String },
  },
  { timestamps: true, collection: "api_hits" },
);

apiHitSchema.index({ clientId: 1, eventId: 1 }, { unique: true });
apiHitSchema.index({ clientId: 1, projectId: 1, timestamp: -1 });
apiHitSchema.index({ clientId: 1, projectId: 1, statusCode: 1, timestamp: -1 });
apiHitSchema.index({ clientId: 1, projectId: 1, endpoint: 1, timestamp: -1 });
apiHitSchema.index({ clientId: 1, projectId: 1, aggregatedAt: 1, _id: 1 });
apiHitSchema.index({ timestamp: 1 }, { expireAfterSeconds: 2592000 });

export default mongoose.model("ApiHit", apiHitSchema);
