// src/reactions/reaction.notifications.ts
import { db } from "../db/index.js";
import { isValidId } from "../utils/validate.js";

export async function getReactionNotifications(userId: number) {
  const { rows } = await db.query(
    `SELECT
       n.id, n.message_id, n.actor_id, n.recipient_id, n.emoji,
       CASE WHEN n.actor_id = $1 THEN n.actor_is_read ELSE n.recipient_is_read END AS is_read,
       n.created_at, n.updated_at,
       (n.actor_id = $1) AS is_outgoing,
       u.id AS peer_id, u.name AS peer_name, u.username AS peer_username,
       u.user_id AS peer_user_id, u.profile_photo AS peer_profile_photo
     FROM chat_reaction_notifications n
     JOIN users u
       ON u.id = CASE WHEN n.recipient_id = $1 THEN n.actor_id ELSE n.recipient_id END
     WHERE n.recipient_id = $1 OR n.actor_id = $1
     ORDER BY n.updated_at DESC, n.id DESC
     LIMIT 30`,
    [userId]
  );

  return rows.map((row: any) => ({
    ...row,
    actor: {
      id: row.peer_id,
      user_id: row.peer_user_id,
      username: row.peer_username,
      name: row.peer_name,
      profile_photo: row.peer_profile_photo,
    },
  }));
}

export async function markReactionNotificationRead(
  userId: number,
  notificationId: number
) {
  if (!isValidId(notificationId)) return;

  await db.query(
    `UPDATE chat_reaction_notifications
     SET
       actor_is_read = CASE WHEN actor_id = $2 THEN 1 ELSE actor_is_read END,
       recipient_is_read = CASE WHEN recipient_id = $2 THEN 1 ELSE recipient_is_read END,
       is_read = CASE
         WHEN actor_id = $2 AND recipient_is_read = 1 THEN 1
         WHEN recipient_id = $2 AND actor_is_read = 1 THEN 1
         WHEN actor_id = $2 AND recipient_id = $2 THEN 1
         ELSE is_read
       END,
       updated_at = NOW()
     WHERE id = $1
       AND (recipient_id = $2 OR actor_id = $2)`,
    [notificationId, userId]
  );
}
