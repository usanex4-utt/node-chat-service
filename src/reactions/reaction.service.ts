// src/reactions/reaction.service.ts
import type { Namespace } from "socket.io";
import { db } from "../db/index.js";
import { userRoom } from "../redis/index.js";
import type { AuthedUser } from "../auth/session.js";
import { requireConnected } from "../chat/chat.history.js";
import { pushReactionIfOffline } from "./reaction.push.js";

export async function handleReaction(
  nsp: Namespace,
  actor: AuthedUser,
  payload: { peerId: number; messageId: number | string; emoji: string }
) {
  const peerId = Number(payload?.peerId);
  const messageId = Number(payload?.messageId);
  const emoji = String(payload?.emoji ?? "").trim();

  if (!Number.isSafeInteger(peerId) || peerId <= 0 || peerId === actor.id)
    return { error: "invalid_peer" };
  if (!Number.isSafeInteger(messageId) || messageId <= 0)
    return { error: "invalid_message" };
  if (!emoji || emoji.length > 32) return { error: "invalid_emoji" };

  if (!(await requireConnected(actor.id, peerId)))
    return { error: "not_connected" };

  const { rows: messageRows } = await db.query(
    `SELECT id, sender_id, receiver_id
     FROM chat_messages
     WHERE id = $1 AND is_deleted = 0
       AND ((sender_id = $2 AND receiver_id = $3)
         OR (sender_id = $3 AND receiver_id = $2))
     LIMIT 1`,
    [messageId, actor.id, peerId]
  );
  if (!messageRows.length) return { error: "message_not_found" };

  const message = messageRows[0];
  const recipientId =
    Number(message.sender_id) === actor.id
      ? Number(message.receiver_id)
      : Number(message.sender_id);

  const { rows } = await db.query(
    `INSERT INTO chat_message_reactions
       (message_id, actor_id, recipient_id, emoji, created_at, updated_at)
     VALUES ($1,$2,$3,$4,NOW(),NOW())
     ON CONFLICT (message_id, actor_id)
     DO UPDATE SET recipient_id = EXCLUDED.recipient_id,
       emoji = EXCLUDED.emoji, updated_at = NOW()
     RETURNING id, message_id, actor_id, recipient_id, emoji, created_at, updated_at`,
    [messageId, actor.id, recipientId, emoji]
  );

  const reaction = {
    ...rows[0],
    actor: {
      id: actor.id, user_id: actor.user_id, name: actor.name,
      username: actor.username, profile_photo: actor.profile_photo,
    },
  };

  const { rows: notificationRows } = await db.query(
    `INSERT INTO chat_reaction_notifications
       (message_id, actor_id, recipient_id, emoji, is_read,
        actor_is_read, recipient_is_read, created_at, updated_at)
     VALUES ($1,$2,$3,$4,0,0,0,NOW(),NOW())
     ON CONFLICT (message_id, actor_id, recipient_id)
     DO UPDATE SET emoji = EXCLUDED.emoji, is_read = 0,
       actor_is_read = 0, recipient_is_read = 0, updated_at = NOW()
     RETURNING id, message_id, actor_id, recipient_id, emoji,
       is_read, actor_is_read, recipient_is_read, created_at, updated_at`,
    [messageId, actor.id, recipientId, emoji]
  );

  const notification = notificationRows.length
    ? {
        ...notificationRows[0],
        actor: reaction.actor,
        message_preview: "Reacted to your message",
      }
    : null;

  const event = { message_id: messageId, peer_id: actor.id, reaction, notification };

  nsp.to(userRoom(actor.id)).emit("chat:reaction:update", event);
  nsp.to(userRoom(recipientId)).emit("chat:reaction:update", event);

  if (notification) {
    nsp.to(userRoom(recipientId)).emit("chat:reaction:notification", notification);
    pushReactionIfOffline(actor, recipientId, messageId, emoji).catch((err) =>
      console.warn("[chat] reaction push failed:", err)
    );
  }

  return { status: "saved", ...event };
}

export async function handleReactionDelete(
  nsp: Namespace,
  requester: AuthedUser,
  payload: { peerId: number; messageId: number | string }
) {
  const peerId = Number(payload?.peerId);
  const messageId = Number(payload?.messageId);

  if (
    !Number.isSafeInteger(peerId) || peerId <= 0 || peerId === requester.id ||
    !Number.isSafeInteger(messageId) || messageId <= 0
  ) return { error: "invalid_payload" };

  if (!(await requireConnected(requester.id, peerId)))
    return { error: "not_connected" };

  const { rows } = await db.query(
    `SELECT r.id, r.actor_id, r.recipient_id, r.emoji
     FROM chat_message_reactions r
     JOIN chat_messages m ON m.id = r.message_id
     WHERE r.message_id = $1 AND m.is_deleted = 0
       AND ((m.sender_id = $2 AND m.receiver_id = $3)
         OR (m.sender_id = $3 AND m.receiver_id = $2))
       AND (r.actor_id = $2 OR r.recipient_id = $2)
     LIMIT 1`,
    [messageId, requester.id, peerId]
  );
  if (!rows.length) return { error: "reaction_not_found" };

  const reaction = rows[0];
  const { rowCount } = await db.query(
    `DELETE FROM chat_message_reactions WHERE id = $1`,
    [reaction.id]
  );
  if (!rowCount) return { error: "reaction_not_found" };

  await db.query(
    `DELETE FROM chat_reaction_notifications
     WHERE message_id = $1 AND actor_id = $2 AND recipient_id = $3`,
    [messageId, reaction.actor_id, reaction.recipient_id]
  );

  const event = {
    message_id: messageId,
    peer_id: requester.id,
    reaction_id: reaction.id,
    actor_id: reaction.actor_id,
    emoji: reaction.emoji,
    deleted: true,
  };

  nsp.to(userRoom(Number(reaction.actor_id))).emit("chat:reaction:deleted", event);
  nsp.to(userRoom(Number(reaction.recipient_id))).emit("chat:reaction:deleted", event);

  return { status: "deleted", ...event };
}