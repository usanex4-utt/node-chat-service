// src/chat/chat.receipts.ts
import type { Namespace, Socket } from "socket.io";
import { db } from "../db/index.js";
import { redis, keys, userRoom } from "../redis/index.js";
import type { AuthedUser } from "../auth/session.js";
import type { ChatDeliveredPayload, ChatReadPayload } from "./chat.types.js";
import { requireConnected } from "./chat.history.js";

export async function handleDelivered(
  nsp: Namespace,
  _socket: Socket,
  receiver: AuthedUser,
  payload: ChatDeliveredPayload
) {
  const peerId = Number(payload?.peerId);
  const messageId = Number(payload?.messageId);

  if (
    !Number.isSafeInteger(peerId) || peerId <= 0 || peerId === receiver.id ||
    !Number.isSafeInteger(messageId) || messageId <= 0
  ) return;

  if (!(await requireConnected(receiver.id, peerId))) return;

  const { rowCount } = await db.query(
    `UPDATE chat_messages
     SET is_delivered = 1, updated_at = NOW()
     WHERE id = $1 AND sender_id = $2 AND receiver_id = $3
       AND is_deleted = 0 AND is_delivered = 0`,
    [messageId, peerId, receiver.id]
  );

  if ((rowCount ?? 0) > 0) {
    nsp.to(userRoom(peerId)).emit("chat:receipt", {
      message_id: messageId,
      status: "delivered",
    });
  }
}

export async function handleRead(
  nsp: Namespace,
  _socket: Socket,
  reader: AuthedUser,
  payload: ChatReadPayload
) {
  const peerId = Number(payload?.peerId);
  const messageId = Number(payload?.messageId);

  if (
    !Number.isSafeInteger(peerId) || peerId <= 0 || peerId === reader.id ||
    !Number.isSafeInteger(messageId) || messageId <= 0
  ) return;

  if (!(await requireConnected(reader.id, peerId))) return;

  const { rows } = await db.query<{ id: number }>(
    `UPDATE chat_messages
     SET is_read = 1, is_delivered = 1, updated_at = NOW()
     WHERE sender_id = $1 AND receiver_id = $2 AND id <= $3
       AND is_read = 0 AND is_deleted = 0
     RETURNING id`,
    [peerId, reader.id, messageId]
  );

  if (rows.length === 0) return;

  await redis
    .eval(
      `local count = redis.call('HINCRBY', KEYS[1], ARGV[1], -tonumber(ARGV[2]))
       if count <= 0 then
         redis.call('HDEL', KEYS[1], ARGV[1])
         return 0
       end
       return count`,
      1,
      keys.unread(reader.id),
      String(peerId),
      String(rows.length)
    )
    .catch(() => {});

  for (const row of rows) {
    nsp.to(userRoom(peerId)).emit("chat:receipt", {
      message_id: row.id,
      status: "read",
    });
  }
}