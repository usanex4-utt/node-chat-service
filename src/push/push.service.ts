// src/push/push.service.ts
import axios from "axios";
import { ENV } from "../config/env.js";
import { presence } from "../presence/presence.service.js";
import type { AuthedUser } from "../auth/session.js";

export async function pushIfOffline(
  sender: AuthedUser,
  receiverId: number,
  content: string,
  mediaType: string | null | undefined,
  messageId: number
) {
  if (await presence.isOnline(receiverId)) return;
  if (!ENV.FASTAPI_INTERNAL_PUSH_URL || !ENV.FASTAPI_INTERNAL_PUSH_SECRET) return;

  const body =
    (content && content.trim()) ||
    (mediaType ? `Sent a ${mediaType}` : "New message");

  await axios.post(
    ENV.FASTAPI_INTERNAL_PUSH_URL,
    {
      user_id: receiverId,
      title: `New message from ${sender.name}`,
      body: body.slice(0, 100),
      data: {
        type: "chat",
        message_id: String(messageId),
        sender_id: String(sender.id),
        sender_user_id: sender.user_id,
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