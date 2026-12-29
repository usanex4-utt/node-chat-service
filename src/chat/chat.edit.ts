// src/chat/chat.edit.ts
import type { Namespace } from "socket.io";
import { db } from "../db/index.js";
import { userRoom } from "../redis/index.js";
import { MAX_MESSAGE_LENGTH } from "../config/constants.js";
import type { AuthedUser } from "../auth/session.js";
import type { ChatEditPayload } from "./chat.types.js";
import { rateLimit } from "./chat.validation.js";
import { requireConnected } from "./chat.access.js";
import { isValidId, isValidPeer } from "../utils/validate.js";

export async function handleEdit(
  nsp: Namespace,
  editor: AuthedUser,
  payload: ChatEditPayload
) {
  const peerId = Number(payload?.peerId);
  const messageId = Number(payload?.messageId);
  const content = (payload?.content ?? "").toString().trim();

  if (!isValidPeer(peerId, editor.id))
    return { error: "invalid_peer" };
  if (!isValidId(messageId))
    return { error: "invalid_message" };
  if (!content || content.length > MAX_MESSAGE_LENGTH)
    return { error: "invalid_content" };

  if (!(await requireConnected(editor.id, peerId)))
    return { error: "not_connected" };

  const allowed = await rateLimit("chat_edit", editor.id);
  if (!allowed) return { error: "rate_limited" };

  const { rows } = await db.query(
    `UPDATE chat_messages
     SET content = $1, is_edited = 1, updated_at = NOW()
     WHERE id = $2 AND sender_id = $3 AND receiver_id = $4
       AND is_deleted = 0 AND media_url IS NULL
       AND content NOT LIKE '{"type":"call_event"%'
     RETURNING id, sender_id, receiver_id, content, media_url, media_type,
       reply_to_message_id, is_read, is_delivered, is_deleted, is_edited,
       created_at, updated_at`,
    [content, messageId, editor.id, peerId]
  );
  if (!rows.length) return { error: "message_not_editable" };

  const message = rows[0];
  nsp.to(userRoom(editor.id)).emit("chat:message:edited", { message });
  nsp.to(userRoom(peerId)).emit("chat:message:edited", { message });
  return { status: "edited", message };
}
