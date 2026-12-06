import { randomUUID } from "node:crypto";
import { db } from "../db.js";
import { redis } from "../redis.js";
import type { AuthedUser } from "../auth.js";

export interface SendMessageInput {
  receiverId: number;
  content: string;
  mediaUrl?: string | null;
  mediaType?: string | null;
  replyToMessageId?: number | null;
  clientMessageId?: string | null;
}

export interface ChatMessageRow {
  id: number;
  sender_id: number;
  receiver_id: number;
  content: string | null;
  media_url: string | null;
  media_type: string | null;
  reply_to_message_id: number | null;
  is_read: number;
  is_delivered: number;
  is_deleted: number;
  created_at: string;
  updated_at: string;
}

/** Enforce that the two users are connected (same rule as FastAPI). */
export async function requireConnection(
  userA: number,
  userB: number
): Promise<void> {
  if (userA === userB) {
    const err: any = new Error("You cannot chat with yourself.");
    err.status = 400;
    throw err;
  }

  const { rows } = await db.query(
    `SELECT id FROM user_connections
     WHERE status IN ('connected','accepted')
       AND (
         (user_one_id = $1 AND user_two_id = $2) OR
         (user_one_id = $2 AND user_two_id = $1)
       )
     LIMIT 1`,
    [userA, userB]
  );

  if (rows.length === 0) {
    const err: any = new Error(
      "You can only chat after your connection request is accepted."
    );
    err.status = 403;
    throw err;
  }
}

export async function sendMessage(
  sender: AuthedUser,
  input: SendMessageInput
): Promise<ChatMessageRow> {
  const content = (input.content ?? "").trim();
  if (content.length > 10_000) {
    const err: any = new Error("Message is too long (max 10,000 chars).");
    err.status = 400;
    throw err;
  }
  if (!content && !input.mediaUrl) {
    const err: any = new Error("Message cannot be empty.");
    err.status = 400;
    throw err;
  }

  await requireConnection(sender.id, input.receiverId);

  // ---- Idempotency (same lock key shape as FastAPI) ----
  const clientId = input.clientMessageId?.trim() || randomUUID();
  const lockKey = `usanex:idem:lock:chat:${sender.id}:${input.receiverId}:${clientId}`;
  const resultKey = `usanex:idem:result:chat:${sender.id}:${input.receiverId}:${clientId}`;

  const locked = await redis.set(lockKey, "1", "EX", 300, "NX");
  if (locked !== "OK") {
    const cached = await redis.get(resultKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      // Re-fetch so client gets latest row
      const { rows } = await db.query(
        `SELECT * FROM chat_messages WHERE id = $1`,
        [parsed.message?.id]
      );
      if (rows.length > 0) return rows[0];
    }
    const err: any = new Error("Message is already being processed.");
    err.status = 409;
    throw err;
  }

  try {
    // ---- Validate reply target if provided ----
    if (input.replyToMessageId) {
      const { rows } = await db.query(
        `SELECT id FROM chat_messages
         WHERE id = $1 AND is_deleted = 0
           AND ((sender_id = $2 AND receiver_id = $3)
             OR (sender_id = $3 AND receiver_id = $2))
         LIMIT 1`,
        [input.replyToMessageId, sender.id, input.receiverId]
      );
      if (rows.length === 0) {
        const err: any = new Error("Invalid reply message.");
        err.status = 400;
        throw err;
      }
    }

    const { rows } = await db.query<ChatMessageRow>(
      `INSERT INTO chat_messages
         (sender_id, receiver_id, content, media_url, media_type,
          reply_to_message_id, is_read, is_delivered, is_deleted,
          created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,0,0,0, NOW(), NOW())
       RETURNING *`,
      [
        sender.id,
        input.receiverId,
        content || null,
        input.mediaUrl ?? null,
        input.mediaType ?? null,
        input.replyToMessageId ?? null,
      ]
    );

    const message = rows[0];

    // Unread counter for receiver (hash keyed by sender.id, same as FastAPI)
    await redis.hincrby(`usanex:unread:${input.receiverId}`, String(sender.id), 1);

    // Cache result for idempotency retries
    await redis.set(resultKey, JSON.stringify({ message }), "EX", 600);

    return message;
  } catch (e) {
    await redis.del(lockKey).catch(() => {});
    throw e;
  }
}

export async function markMessagesRead(
  readerId: number,
  peerId: number
): Promise<number> {
  const { rowCount } = await db.query(
    `UPDATE chat_messages
     SET is_read = 1, updated_at = NOW()
     WHERE sender_id = $1 AND receiver_id = $2 AND is_read = 0 AND is_deleted = 0`,
    [peerId, readerId]
  );
  await redis.hdel(`usanex:unread:${readerId}`, String(peerId)).catch(() => {});
  return rowCount ?? 0;
}

export async function getHistory(
  userId: number,
  peerId: number,
  limit = 100,
  offset = 0
): Promise<ChatMessageRow[]> {
  const safeLimit = Math.min(Math.max(limit, 1), 500);
  const { rows } = await db.query<ChatMessageRow>(
    `SELECT * FROM chat_messages
     WHERE is_deleted = 0
       AND ((sender_id = $1 AND receiver_id = $2)
         OR (sender_id = $2 AND receiver_id = $1))
     ORDER BY created_at ASC, id ASC
     LIMIT $3 OFFSET $4`,
    [userId, peerId, safeLimit, Math.max(offset, 0)]
  );
  return rows;
}