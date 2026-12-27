import { redis, idemResKey } from "../redis/index.js";
import { IDEM_RESULT_TTL } from "../config/constants.js";
import type { InsertedRow } from "./chat.types.js";

export function duplicateResult(clientMessageId: string, row: InsertedRow) {
  return {
    client_message_id: clientMessageId,
    message_id: row.id,
    created_at: row.created_at,
    status: "sent",
    duplicate: true,
  };
}

export async function readSentResult(
  base: string
): Promise<InsertedRow | null> {
  try {
    const raw = await redis.get(idemResKey(base));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      message_id: number;
      created_at: string;
    };
    return { id: parsed.message_id, created_at: parsed.created_at };
  } catch (error) {
    console.warn("[chat] idempotency cache read failed:", error);
    return null;
  }
}

export async function cacheSentResult(
  base: string,
  row: InsertedRow
): Promise<void> {
  await redis
    .set(
      idemResKey(base),
      JSON.stringify({ message_id: row.id, created_at: row.created_at }),
      "EX",
      IDEM_RESULT_TTL
    )
    .catch((error) =>
      console.warn("[chat] idempotency result cache failed:", error)
    );
}
