import config from "./env.js";
import logger from "./logger.js";
import mongoose from "mongoose";

/**
 * MongoDB database connector
 */
class MongoConnection {
  connection: mongoose.Connection | null;
  constructor() {
    this.connection = null;
  }

  /**
   * Connect to MongoDB
   * @returns {Promise<mongoose.Connection>}
   */
  async connect() {
    try {
      if (this.connection?.readyState === 1) {
        logger.info("Mongodb already connected");
        return this.connection;
      }

      const options: mongoose.ConnectOptions = { dbName: config.mongo.dbName, serverSelectionTimeoutMS: 5000 };
      // Docker replica-set hostnames are not resolvable from a local Node process.
      if (/^mongodb:\/\/(?:[^@/]+@)?(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//.test(config.mongo.uri) &&
          !/[?&]directConnection=/.test(config.mongo.uri)) options.directConnection = true;
      await mongoose.connect(config.mongo.uri, options);

      this.connection = mongoose.connection;

      logger.info("MongoDB connected");

      this.connection.on("error", (err) => {
        logger.error("MongoDB connection error: ", err);
        this.connection = mongoose.connection;
      });

      this.connection.on("disconnected", () => {
        logger.error("MongoDB disconnected!");
      });

      return this.connection;
    } catch (error) {
      logger.error("Failed to connect to MongoDB: ", error);
      throw error;
    }
  }

  /**
   * This helps to disconnect active mongodb connection
   */
  async disconnect() {
    try {
      if (this.connection) {
        await mongoose.disconnect();
        this.connection = null;
        logger.info("MongoDB disconnected!");
      }
    } catch (error) {
      logger.error("Failed to disconnect to MongoDB: ", error);
      throw error;
    }
  }

  /**
   * Get Active connection
   * @returns {mongoose.Connection}
   */
  getConnection() {
    return this.connection;
  }
}

export default new MongoConnection();
