// src/chat/chat.send.ts
import { randomUUID } from "node:crypto";
import type { Server, Namespace, Socket } from "socket.io";
import { db } from "../db/index.js";
import { redis, idemLockKey, idemResKey, keys, userRoom } from "../redis/index.js";
import { IDEM_LOCK_TTL, IDEM_RESULT_TTL, MAX_CLIENT_MESSAGE_ID_LENGTH, MAX_MESSAGE_LENGTH } from "../config/constants.js";
import type { AuthedUser } from "../auth/session.js";
import type { ChatSendPayload, InsertedRow } from "./chat.types.js";
import { normalizeMediaUrl, normalizeMediaType, rateLimit } from "./chat.validation.js";
import { requireConnected } from "./chat.history.js";
import { pushIfOffline } from "../push/push.service.js";

export async function handleSend(
  nsp: Namespace,
  sender: AuthedUser,
  socket: Socket,
  payload: ChatSendPayload
) {
  const receiverId = Number(payload?.receiverId);
  const content = (payload?.content ?? "").toString().slice(0, MAX_MESSAGE_LENGTH);
  const clientMessageId = (payload?.clientMessageId ?? "").toString().trim();
  const mediaUrl = normalizeMediaUrl(payload?.mediaUrl);
  const mediaType = normalizeMediaType(payload?.mediaType);
  const rawReplyId = payload?.replyToMessageId ?? null;

  if (!Number.isSafeInteger(receiverId) || receiverId <= 0)
    return { error: "invalid_receiver" };
  if (!clientMessageId || clientMessageId.length > MAX_CLIENT_MESSAGE_ID_LENGTH)
    return { error: "missing_client_message_id" };
  if (sender.id === receiverId)
    return { error: "cannot_message_self" };
  if (mediaUrl === undefined) return { error: "invalid_media_url" };
  if (mediaType === undefined) return { error: "invalid_media_type" };
  if (mediaUrl && !mediaType) return { error: "media_type_required" };
  if (!mediaUrl && mediaType) return { error: "media_url_required" };
  if (!content.trim() && !mediaUrl) return { error: "empty_message" };

  const replyToMessageId = rawReplyId === null ? null : Number(rawReplyId);
  if (
    replyToMessageId !== null &&
    (!Number.isSafeInteger(replyToMessageId) || replyToMessageId <= 0)
  )
    return { error: "invalid_reply" };

  const rl = await rateLimit("chat_send", sender.id);
  if (!rl) return { error: "rate_limited" };

  if (!(await requireConnected(sender.id, receiverId)))
    return { error: "not_connected" };

  const idemBase = `${sender.id}:${receiverId}:${clientMessageId}`;

  const cached = await redis
    .get(idemResKey(idemBase))
    .catch((err) => {
      console.warn("[chat] idempotency cache read failed:", err);
      return null;
    });

  if (cached) {
    try {
      const parsed = JSON.parse(cached) as { message_id: number; created_at: string };
      return {
        client_message_id: clientMessageId,
        message_id: parsed.message_id,
        created_at: parsed.created_at,
        status: "sent",
        duplicate: true,
      };
    } catch {
      console.warn("[chat] invalid idempotency cache entry");
    }
  }

  if (replyToMessageId !== null) {
    const { rows } = await db.query(
      `SELECT id FROM chat_messages
       WHERE id = $1 AND is_deleted = 0
         AND ((sender_id = $2 AND receiver_id = $3)
           OR (sender_id = $3 AND receiver_id = $2))
       LIMIT 1`,
      [replyToMessageId, sender.id, receiverId]
    );
    if (!rows.length) return { error: "invalid_reply" };
  }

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
    const secondCached = await redis.get(idemResKey(idemBase)).catch(() => null);
    if (secondCached) {
      try {
        const parsed = JSON.parse(secondCached);
        return {
          client_message_id: clientMessageId,
          message_id: parsed.message_id,
          created_at: parsed.created_at,
          status: "sent",
          duplicate: true,
        };
      } catch {
        /* fallthrough */
      }
    }
    return { error: "already_processing" };
  }

  try {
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
        sender.id, receiverId, content || null, mediaUrl, mediaType,
        replyToMessageId, clientMessageId,
      ]
    );

    const inserted = rows[0];
    if (!inserted) {
      const existing = await db.query<InsertedRow & { receiver_id: number }>(
        `SELECT id, receiver_id, created_at
         FROM chat_messages
         WHERE sender_id = $1 AND client_message_id = $2
         LIMIT 1`,
        [sender.id, clientMessageId]
      );
      const previous = existing.rows[0];
      if (!previous) return { error: "db_error" };
      if (Number(previous.receiver_id) !== receiverId)
        return { error: "idempotency_conflict" };

      const result = {
        client_message_id: clientMessageId,
        message_id: previous.id,
        created_at: previous.created_at,
        status: "sent",
        duplicate: true,
      };
      await redis
        .set(
          idemResKey(idemBase),
          JSON.stringify({ message_id: previous.id, created_at: previous.created_at }),
          "EX",
          IDEM_RESULT_TTL
        )
        .catch(() => {});
      return result;
    }

    const wireMessage = {
      id: inserted.id,
      sender_id: sender.id,
      receiver_id: receiverId,
      content: content || null,
      media_url: mediaUrl,
      media_type: mediaType,
      reply_to_message_id: replyToMessageId,
      is_read: 0,
      is_delivered: 0,
      is_deleted: 0,
      is_edited: 0,
      created_at: inserted.created_at,
      updated_at: inserted.created_at,
      client_message_id: clientMessageId,
    };

    await redis
      .set(
        idemResKey(idemBase),
        JSON.stringify({ message_id: inserted.id, created_at: inserted.created_at }),
        "EX",
        IDEM_RESULT_TTL
      )
      .catch((err) => console.warn("[chat] idempotency result cache failed:", err));

    nsp.to(userRoom(receiverId)).emit("chat:message", { message: wireMessage });
    nsp.to(userRoom(sender.id)).emit("chat:message", { message: wireMessage });
    socket.emit("chat:ack", {
      client_message_id: clientMessageId,
      message_id: inserted.id,
      created_at: inserted.created_at,
      status: "sent",
    });

    await redis
      .hincrby(keys.unread(receiverId), String(sender.id), 1)
      .catch(() => {});

    pushIfOffline(sender, receiverId, content, mediaType, inserted.id).catch(
      (err) => console.warn("[chat] push failed:", err)
    );

    return {
      client_message_id: clientMessageId,
      message_id: inserted.id,
      created_at: inserted.created_at,
      status: "sent",
    };
  } catch (err) {
    console.error("[chat] send db error:", err);
    socket.emit("chat:error", {
      client_message_id: clientMessageId,
      code: 500,
      message: "Message could not be saved.",
    });
    return { error: "db_error" };
  } finally {
    await redis
      .eval(
        `if redis.call("GET", KEYS[1]) == ARGV[1] then
           return redis.call("DEL", KEYS[1])
         end
         return 0`,
        1,
        lockKey,
        lockToken
      )
      .catch((err) =>
        console.warn("[chat] idempotency lock release failed:", err)
      );
  }
}