import { metrics } from "../observability/metrics.js";
import pg from "pg";
import logger from "./logger.js";
import config from "./env.js";

const { Pool } = pg;

class PostgresConnection {
  pool: pg.Pool | null;
  constructor() {
    this.pool = null;
  }

  getPool() {
    if (!this.pool) {
      this.pool = new Pool({
        host: config.postgres.host,
        port: config.postgres.port,
        database: config.postgres.database,
        user: config.postgres.user,
        password: config.postgres.password,
        max: 20,
        statement_timeout: 15000,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 2000,
      });

      this.pool.on("error", (err) => {
        logger.error("Unexpected error on idle PG Client", err);
      });

      logger.info("PG Pool Created");
    }
    return this.pool;
  }

  async testConnection() {
    try {
      const pool = this.getPool();
      const client = await pool.connect();
      let result;
      try {
        result = await client.query("SELECT NOW()");
      } finally {
        client.release();
      }

      logger.info(`PG connected successfully at ${result.rows[0].now}`);
    } catch (error) {
      logger.error("Failed to connect to PG", error);
      throw error;
    }
  }

  async query<Row extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params?: unknown[]) {
    const pool = this.getPool();
    const start = Date.now();

    try {
      const result = await pool.query<Row>(text, params);
      const duration = Date.now() - start;
      logger.debug("Executed query", { text, duration, rows: result.rowCount });
      return result;
    } catch (error) {
      logger.error("Query error: ", { text, error: error instanceof Error ? error.message : "Unknown database error" });
      throw error;
    } finally { metrics.postgresDuration.observe((Date.now() - start) / 1000); }
  }

  async close() {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
      logger.info("PG pool closed!");
    }
  }
}

export default new PostgresConnection();
