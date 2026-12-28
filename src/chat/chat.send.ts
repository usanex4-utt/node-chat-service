import { randomUUID } from "node:crypto";
import type { Namespace, Socket } from "socket.io";
import { db } from "../db/index.js";
import {
  redis,
  idemLockKey,
  keys,
  releaseLock,
  userRoom,
} from "../redis/index.js";
import {
  IDEM_LOCK_TTL,
  MAX_CLIENT_MESSAGE_ID_LENGTH,
  MAX_MESSAGE_LENGTH,
} from "../config/constants.js";
import type { AuthedUser } from "../auth/session.js";
import { pushNewMessage } from "../push/push.service.js";
import { isValidId } from "../utils/validate.js";
import type { ChatSendPayload, InsertedRow } from "./chat.types.js";
import {
  normalizeMediaUrl,
  normalizeMediaType,
  rateLimit,
} from "./chat.validation.js";
import { requireConnected } from "./chat.access.js";
import {
  cacheSentResult,
  duplicateResult,
  readSentResult,
} from "./chat.idempotency.js";

interface OutgoingMessage {
  receiverId: number;
  content: string;
  clientMessageId: string;
  mediaUrl: string | null;
  mediaType: string | null;
  replyToMessageId: number | null;
}

function parseMessage(
  senderId: number,
  payload: ChatSendPayload
): OutgoingMessage | { error: string } {
  const receiverId = Number(payload?.receiverId);
  const content = (payload?.content ?? "")
    .toString()
    .slice(0, MAX_MESSAGE_LENGTH);
  const clientMessageId = (payload?.clientMessageId ?? "").toString().trim();
  const mediaUrl = normalizeMediaUrl(payload?.mediaUrl);
  const mediaType = normalizeMediaType(payload?.mediaType);
  const rawReplyId = payload?.replyToMessageId ?? null;

  if (!isValidId(receiverId)) return { error: "invalid_receiver" };
  if (
    !clientMessageId ||
    clientMessageId.length > MAX_CLIENT_MESSAGE_ID_LENGTH
  )
    return { error: "missing_client_message_id" };
  if (senderId === receiverId) return { error: "cannot_message_self" };
  if (mediaUrl === undefined) return { error: "invalid_media_url" };
  if (mediaType === undefined) return { error: "invalid_media_type" };
  if (mediaUrl && !mediaType) return { error: "media_type_required" };
  if (!mediaUrl && mediaType) return { error: "media_url_required" };
  if (!content.trim() && !mediaUrl) return { error: "empty_message" };

  const replyToMessageId = rawReplyId === null ? null : Number(rawReplyId);
  if (replyToMessageId !== null && !isValidId(replyToMessageId))
    return { error: "invalid_reply" };

  return {
    receiverId,
    content,
    clientMessageId,
    mediaUrl,
    mediaType,
    replyToMessageId,
  };
}

async function isReplyInThread(
  replyId: number,
  senderId: number,
  receiverId: number
): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT id FROM chat_messages
     WHERE id = $1 AND is_deleted = 0
       AND ((sender_id = $2 AND receiver_id = $3)
         OR (sender_id = $3 AND receiver_id = $2))
     LIMIT 1`,
    [replyId, senderId, receiverId]
  );
  return rows.length > 0;
}

/** The insert hit an existing client_message_id: report the original row. */
async function resolveConflict(
  senderId: number,
  message: OutgoingMessage,
  idemBase: string
) {
  const { rows } = await db.query<InsertedRow & { receiver_id: number }>(
    `SELECT id, receiver_id, created_at
     FROM chat_messages
     WHERE sender_id = $1 AND client_message_id = $2
     LIMIT 1`,
    [senderId, message.clientMessageId]
  );
  const previous = rows[0];
  if (!previous) return { error: "db_error" };
  if (Number(previous.receiver_id) !== message.receiverId)
    return { error: "idempotency_conflict" };

  await cacheSentResult(idemBase, previous);
  return duplicateResult(message.clientMessageId, previous);
}

async function saveAndDeliver(
  nsp: Namespace,
  sender: AuthedUser,
  socket: Socket,
  message: OutgoingMessage,
  idemBase: string
) {
  const { receiverId, content, clientMessageId, mediaUrl, mediaType } =
    message;

  const { rows } = await db.query<InsertedRow>(
    `INSERT INTO chat_messages
      (sender_id, receiver_id, content, media_url, media_type,
       reply_to_message_id, client_message_id, is_read, is_delivered,
       is_deleted, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,0,NOW(),NOW())
     ON CONFLICT (sender_id, client_message_id)
     WHERE client_message_id IS NOT NULL
     DO NOTHING
     RETURNING id, created_at`,
    [
      sender.id,
      receiverId,
      content || null,
      mediaUrl,
      mediaType,
      message.replyToMessageId,
      clientMessageId,
    ]
  );

  const inserted = rows[0];
  if (!inserted) return resolveConflict(sender.id, message, idemBase);

  const wireMessage = {
    id: inserted.id,
    sender_id: sender.id,
    receiver_id: receiverId,
    content: content || null,
    media_url: mediaUrl,
    media_type: mediaType,
    reply_to_message_id: message.replyToMessageId,
    is_read: 0,
    is_delivered: 0,
    is_deleted: 0,
    is_edited: 0,
    created_at: inserted.created_at,
    updated_at: inserted.created_at,
    client_message_id: clientMessageId,
  };
  const result = {
    client_message_id: clientMessageId,
    message_id: inserted.id,
    created_at: inserted.created_at,
    status: "sent",
  };

  await cacheSentResult(idemBase, inserted);

  nsp.to(userRoom(receiverId)).emit("chat:message", { message: wireMessage });
  nsp.to(userRoom(sender.id)).emit("chat:message", { message: wireMessage });
  socket.emit("chat:ack", result);

  await redis
    .hincrby(keys.unread(receiverId), String(sender.id), 1)
    .catch(() => {});

  pushNewMessage(sender, receiverId, content, mediaType, inserted.id).catch(
    (error) => console.warn("[chat] push failed:", error)
  );

  return result;
}

export async function handleSend(
  nsp: Namespace,
  sender: AuthedUser,
  socket: Socket,
  payload: ChatSendPayload
) {
  const message = parseMessage(sender.id, payload);
  if ("error" in message) return message;

  const { receiverId, clientMessageId, replyToMessageId } = message;

  if (!(await rateLimit("chat_send", sender.id)))
    return { error: "rate_limited" };
  if (!(await requireConnected(sender.id, receiverId)))
    return { error: "not_connected" };

  const idemBase = `${sender.id}:${receiverId}:${clientMessageId}`;

  const cached = await readSentResult(idemBase);
  if (cached) return duplicateResult(clientMessageId, cached);

  if (
    replyToMessageId !== null &&
    !(await isReplyInThread(replyToMessageId, sender.id, receiverId))
  )
    return { error: "invalid_reply" };

  const lockKey = idemLockKey(idemBase);
  const lockToken = randomUUID();
  let locked: string | null;
  try {
    locked = await redis.set(lockKey, lockToken, "EX", IDEM_LOCK_TTL, "NX");
  } catch (error) {
    console.error("[chat] idempotency lock unavailable:", error);
    return { error: "temporarily_unavailable" };
  }

  if (locked !== "OK") {
    const done = await readSentResult(idemBase);
    return done
      ? duplicateResult(clientMessageId, done)
      : { error: "already_processing" };
  }

  try {
    return await saveAndDeliver(nsp, sender, socket, message, idemBase);
  } catch (error) {
    console.error("[chat] send db error:", error);
    socket.emit("chat:error", {
      client_message_id: clientMessageId,
      code: 500,
      message: "Message could not be saved.",
    });
    return { error: "db_error" };
  } finally {
    await releaseLock(lockKey, lockToken).catch((error) =>
      console.warn("[chat] idempotency lock release failed:", error)
    );
  }
}
