import mongoose from 'mongoose';

/**
 * MongoDB schema for API keys
 * Each API key belongs to a client and is used for authentication
 */
const apiKeySchema = new mongoose.Schema(
    {
        keyId: {
            type: String,
            required: true,
            unique: true,
            index: true,
        },
        keyHash: {
            type: String,
            required: true,
            unique: true,
            index: true,
            select: false,
        },
        keyPrefix: {
            type: String,
            required: true,
        },
        projectId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Project',
            required: true,
        },
        clientId: {
            type: mongoose.Schema.Types.ObjectId, // 123
            ref: 'Client',
            required: true,
            index: true,
        },
        name: {
            type: String,
            required: true,
            trim: true,
            maxlength: 100,
        },
        description: {
            type: String,
            maxlength: 500,
            default: '',
        },
        environment: {
            type: String,
            enum: ['production', 'staging', 'development', 'testing'],
            default: 'production',
        },
        isActive: {
            type: Boolean,
            default: true,
        },
        permissions: {
            canIngest: {
                type: Boolean,
                default: true,
            },
            canReadAnalytics: {
                type: Boolean,
                default: false,
            },
            allowedServices: [{
                type: String,
                trim: true,
            }],
        },
        // usage and per-key rate limiting removed
        security: {
            allowedIPs: [{
                type: String,
                validate: {
                    validator: function (v: string) {
                        return /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(v) ||
                            v === '0.0.0.0/0';
                    },
                    message: 'Invalid IP address format'
                }
            }],
            allowedOrigins: [{
                type: String,
                validate: {
                    validator: function (v: string) {
                        return /^https?:\/\/[^\s]+$/.test(v) || v === '*';
                    },
                    message: 'Invalid origin format'
                }
            }],
            lastRotated: {
                type: Date,
                default: Date.now,
            },
            rotationWarningDays: {
                type: Number,
                default: 30,
            },
        },
        expiresAt: {
            type: Date,
            default: () => {
                const days = 365;
                return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
            },
            index: true,
        },
        metadata: {
            createdBy: {
                type: mongoose.Schema.Types.ObjectId,
                ref: 'User',
            },
            purpose: {
                type: String,
                trim: true,
                maxlength: 200,
            },
            tags: [{
                type: String,
                trim: true,
                maxlength: 50,
            }],
        },
        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true,
        },
    },
    {
        timestamps: true,
        collection: 'api_keys',
    }
);

apiKeySchema.index({ clientId: 1, isActive: 1 });
apiKeySchema.index({ clientId: 1, projectId: 1, isActive: 1 });
apiKeySchema.index({ environment: 1, clientId: 1 });


apiKeySchema.methods.isExpired = function () {
    if (!this.expiresAt) return false;
    return new Date(this.expiresAt) < new Date();
};

apiKeySchema.set('toJSON', {
    transform: (doc, result) => {
        Reflect.deleteProperty(result, "keyHash");
        Reflect.deleteProperty(result, "keyValue");
        Reflect.deleteProperty(result, "__v");
        return result;
    },
});

const ApiKey = mongoose.model('ApiKey', apiKeySchema);

export default ApiKey;