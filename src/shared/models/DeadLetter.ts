import mongoose from "mongoose";
const schema = new mongoose.Schema({
  _id: { type: String, required: true },
  clientId: { type: mongoose.Schema.Types.ObjectId, default: null },
  projectId: { type: mongoose.Schema.Types.ObjectId, default: null },
  eventId: String,
  payload: { type: Buffer, required: true, select: false },
  failureReason: { type: String, required: true },
  retryCount: { type: Number, required: true },
  originalQueue: { type: String, required: true },
  failedAt: { type: Date, required: true },
  status: { type: String, enum: ["pending", "replaying", "replayed", "discarded"], default: "pending" },
  replayOwner: String, leaseUntil: Date, replayedAt: Date, discardedAt: Date,
  expiresAt: Date,
}, { timestamps: true, collection: "dead_letters" });
schema.index({ clientId: 1, projectId: 1, status: 1, failedAt: -1 });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export default mongoose.model("DeadLetter", schema);
