
import { Pool } from "pg";
import { ENV } from "../config/env.js";

export const db = new Pool({
  connectionString: ENV.DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

// Handle unexpected errors on idle PostgreSQL clients
db.on("error", (err: Error) => {
  console.error("[Database] Unexpected idle client error:", err);
});
