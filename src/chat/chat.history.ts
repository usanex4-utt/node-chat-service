// src/chat/chat.history.ts
import type { Namespace, Socket } from "socket.io";
import { db } from "../db/index.js";
import { userRoom } from "../redis/index.js";
import type { AuthedUser } from "../auth/session.js";
import type { ChatHistoryPayload } from "./chat.types.js";
import { presence } from "../presence/presence.service.js";
import { refreshMediaUrls } from "./chat.media.js";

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

export async function handleHistory(
  nsp: Namespace,
  socket: Socket,
  user: AuthedUser,
  payload: ChatHistoryPayload
) {
  const peerId = Number(payload?.peerId);
  if (!Number.isSafeInteger(peerId) || peerId <= 0 || peerId === user.id) {
    socket.emit("chat:error", { code: 400, message: "Invalid peer." });
    return;
  }

  try {
    if (!(await requireConnected(user.id, peerId))) {
      socket.emit("chat:error", {
        code: 403,
        message: "You are not connected to this user.",
      });
      return;
    }

    const limit = Math.min(Math.max(Number(payload?.limit) || 100, 1), 200);
    const offset = Math.min(Math.max(Number(payload?.offset) || 0, 0), 1_000_000);

    // Take the newest page, then return it oldest-first as before.
    const { rows } = await db.query(
      `SELECT * FROM (
       SELECT id, sender_id, receiver_id, content, media_url, media_type,
              reply_to_message_id, client_message_id, is_read, is_delivered,
              is_deleted, is_edited, created_at, updated_at,
              COALESCE(
                (SELECT json_agg(
                    json_build_object(
                      'id', r.id, 'message_id', r.message_id,
                      'actor_id', r.actor_id, 'emoji', r.emoji,
                      'updated_at', r.updated_at,
                      'actor', json_build_object(
                        'id', u.id, 'user_id', u.user_id, 'name', u.name,
                        'username', u.username, 'profile_photo', u.profile_photo
                      )
                    ) ORDER BY r.updated_at ASC
                  )
                 FROM chat_message_reactions r
                 JOIN users u ON u.id = r.actor_id
                 WHERE r.message_id = chat_messages.id),
                '[]'::json
              ) AS reactions
       FROM chat_messages
       WHERE is_deleted = 0
         AND ((sender_id = $1 AND receiver_id = $2)
           OR (sender_id = $2 AND receiver_id = $1))
       ORDER BY created_at DESC, id DESC
       LIMIT $3 OFFSET $4
       ) AS page
       ORDER BY created_at ASC, id ASC`,
      [user.id, peerId, limit, offset]
    );

    await refreshMediaUrls(rows);

    socket.emit("chat:history", {
      peerId,
      requestId: payload?.requestId ?? null,
      messages: rows,
    });

    const peerOnline = await presence.isOnline(peerId);
    const lastSeen = peerOnline ? null : await presence.getLastSeen(peerId);
    socket.emit("chat:presence", { userId: peerId, online: peerOnline, lastSeen });
  } catch (err) {
    console.error("[chat] history error:", err);
    socket.emit("chat:error", { code: 500, message: "Could not load history." });
  }
}

export async function broadcastPresence(
  nsp: Namespace,
  userId: number,
  online: boolean,
  lastSeen: string | null
) {
  try {
    const { rows } = await db.query(
      `SELECT DISTINCT
         CASE WHEN user_one_id = $1 THEN user_two_id ELSE user_one_id END AS peer_id
       FROM user_connections
       WHERE status IN ('connected', 'accepted')
         AND (user_one_id = $1 OR user_two_id = $1)`,
      [userId]
    );
    for (const row of rows) {
      const peerId = Number(row.peer_id);
      if (!peerId) continue;
      nsp.to(userRoom(peerId)).emit("chat:presence", {
        userId,
        online,
        lastSeen: online ? null : lastSeen,
      });
    }
  } catch (err) {
    console.error("[chat] presence broadcast error:", err);
  }
}