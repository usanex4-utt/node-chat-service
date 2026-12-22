// src/db/index.ts
import { Pool } from "pg";
import { ENV } from "../config/env.js";

export const db = new Pool({
  connectionString: ENV.DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

db.on("error", (err) => {
  console.error("[db] idle client error:", err);
});