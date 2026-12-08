import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import dotenv from "dotenv";
import { assertNonProductionDbTarget } from "./db-target-guard.mjs";

dotenv.config({ path: ".env.local" });
const target = assertNonProductionDbTarget(process.env, "baseline");

if (process.env.NODE_ENV === "production" || new URL(process.env.APP_URL || "http://localhost").hostname !== "localhost") {
  throw new Error("Baseline schema can only be applied to a localhost development database.");
}
if (!new Set(["localhost", "127.0.0.1", "::1"]).has(process.env.DB_HOST || "")) {
  throw new Error("Baseline schema application is restricted to a local PostgreSQL host.");
}

const required = ["DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD"];

for (const name of required) {
  if (!process.env[name]) {
    throw new Error(`Missing environment variable: ${name}`);
  }
}

const certificate = readFileSync(
  path.join(process.cwd(), "certs", "root.crt"),
  "utf8"
);

const pool = new Pool({
  host: target.host,
  port: target.port,
  database: target.database,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  ssl: {
    ca: certificate,
    rejectUnauthorized: true,
  },
});

try {
  const existingTables = await pool.query(`SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' LIMIT 1`);
  if (existingTables.rowCount) throw new Error("The baseline schema script refuses to run on a non-empty database. Use reviewed migrations for an existing non-production database.");
  const sql = readFileSync(
    path.join(process.cwd(), "database", "schema.sql"),
    "utf8"
  );

  await pool.query(sql);
  console.log("Database schema applied successfully.");
} catch (error) {
  console.error("Schema application failed:", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
