import mongoose from "mongoose";
import SecurityUtils from "../utils/SecurityUtils.js";
import bcrypt from "bcryptjs";

const userSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      minlength: 3,
      validate: {
        validator: function (userName: string) {
          return /^[a-zA-Z0-9_.-]+$/.test(userName);
        },
        message: "Please enter a valid username",
      },
    },

    email: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
      validate: {
        validator: function (email: string) {
          return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
        },
        message: "Please enter a valid email",
      },
    },

    password: {
      type: String,
      required: true,
      select: false,
      validate: {
        validator: function (this: mongoose.Document, password: string) {
          return !this.isModified("password") || SecurityUtils.validatePassword(password).success;
        },
        message: "Password does not meet requirements",
      },
    },

    role: {
      type: String,
      enum: ["super_admin", "client_admin", "client_viewer"],
      default: "client_viewer",
    },

    clientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Client",
      required: function (this: { role: string }): boolean {
        return this.role !== "super_admin";
      },
    },

    isActive: {
      type: Boolean,
      default: true,
    },
    permissions: {
      canCreateApiKeys: {
        type: Boolean,
        default: false,
      },
      canManageUsers: {
        type: Boolean,
        default: false,
      },
      canViewAnalytics: {
        type: Boolean,
        default: true,
      },
      canExportData: {
        type: Boolean,
        default: false,
      },
    },
  },
  {
    timestamps: true,
    collection: "users",
  },
);

userSchema.pre("save", async function () {
  if (this.isModified("password")) {
    this.password = await bcrypt.hash(this.password, 12);
  }
});

userSchema.set("toJSON", {
  transform: (doc, result) => {
    Reflect.deleteProperty(result, "password");
    Reflect.deleteProperty(result, "__v");
    return result;
  },
});

userSchema.index({ clientId: 1, isActive: 1 });
userSchema.index({ role: 1 });

const User = mongoose.model("User", userSchema);

export default User;
