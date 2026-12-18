import mongoose from "mongoose";

const projectSchema = new mongoose.Schema(
  {
    clientId: { type: mongoose.Schema.Types.ObjectId, ref: "Client", required: true },
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 100 },
    slug: { type: String, required: true, trim: true, lowercase: true, match: /^[a-z0-9-]+$/, maxlength: 100 },
    description: { type: String, default: "", maxlength: 500 },
    isActive: { type: Boolean, default: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true, collection: "projects" },
);

projectSchema.index({ clientId: 1, slug: 1 }, { unique: true });
projectSchema.index({ clientId: 1, isActive: 1, createdAt: -1, _id: -1 });

export default mongoose.model("Project", projectSchema);
