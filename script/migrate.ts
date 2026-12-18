import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import postgres from "../src/shared/config/postgres.js";

export async function migrate(pool = postgres.getPool()) {
  const sql = await readFile(new URL("./002-analytics.sql", import.meta.url), "utf8");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(600002)");
    await client.query(sql);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await migrate(); }
  catch { console.error("Analytics migration failed"); process.exitCode = 1; }
  finally { await postgres.close(); }
}
