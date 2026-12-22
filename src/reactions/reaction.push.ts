// src/reactions/reaction.push.ts
import axios from "axios";
import { ENV } from "../config/env.js";
import { presence } from "../presence/presence.service.js";
import type { AuthedUser } from "../auth/session.js";

export async function pushReactionIfOffline(
  actor: AuthedUser,
  recipientId: number,
  messageId: number,
  emoji: string
) {
  if (await presence.isOnline(recipientId)) return;
  if (!ENV.FASTAPI_INTERNAL_PUSH_URL || !ENV.FASTAPI_INTERNAL_PUSH_SECRET) return;

  await axios.post(
    ENV.FASTAPI_INTERNAL_PUSH_URL,
    {
      user_id: recipientId,
      title: `${actor.name} reacted to your message`,
      body: emoji,
      data: {
        type: "message_reaction",
        message_id: String(messageId),
        sender_id: String(actor.id),
        sender_user_id: actor.user_id,
        peer_id: String(actor.id),
        emoji,
      },
    },
    {
      timeout: 8000,
      headers: {
        "x-internal-secret": ENV.FASTAPI_INTERNAL_PUSH_SECRET,
        "content-type": "application/json",
      },
    }
  );
}