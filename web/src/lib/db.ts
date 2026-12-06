import { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";

const requiredEnv = [
  "DB_HOST",
  "DB_NAME",
  "DB_USER",
  "DB_PASSWORD",
];

for (const name of requiredEnv) {
  if (!process.env[name]) {
    throw new Error(`${name} is not configured`);
  }
}

const certificatePath = path.join(process.cwd(), "certs", "root.crt");
const certificate = readFileSync(certificatePath, "utf8");

const globalForDb = globalThis as unknown as {
  dbPool: Pool | undefined;
};

export const db =
  globalForDb.dbPool ??
  new Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    ssl: {
      ca: certificate,
      rejectUnauthorized: true,
    },
    max: 10,
  });

if (process.env.NODE_ENV !== "production") {
  globalForDb.dbPool = db;
}