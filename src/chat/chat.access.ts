import { db } from "../db/index.js";

export async function requireConnected(
  a: number,
  b: number
): Promise<boolean> {
  if (a === b) return true;

  const { rows } = await db.query(
    `SELECT id FROM user_connections
     WHERE status IN ('connected', 'accepted')
       AND ((user_one_id = $1 AND user_two_id = $2)
         OR (user_one_id = $2 AND user_two_id = $1))
     LIMIT 1`,
    [a, b]
  );
  return rows.length > 0;
}
