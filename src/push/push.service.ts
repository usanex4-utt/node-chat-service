// src/push/push.service.ts
import axios from "axios";
import { ENV } from "../config/env.js";
import { presence } from "../presence/presence.service.js";
import { declineToken } from "../calls/call.decline.js";
import type { AuthedUser } from "../auth/session.js";

export async function pushIfOffline(
  sender: AuthedUser,
  receiverId: number,
  content: string,
  mediaType: string | null | undefined,
  messageId: number
) {
  // A locked or backgrounded phone still counts as online for a while, so
  // Android is always pushed (the app stays silent if it is on screen).
  // Web / iOS are only pushed when the user is offline.
  const online = await presence.isOnline(receiverId);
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
        ...(online ? { android_only: "1" } : {}),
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

export async function pushIncomingCall(
  caller: AuthedUser,
  receiverId: number,
  callType: "audio" | "video",
  callId: string
) {
  const publicUrl = (process.env.RENDER_EXTERNAL_URL || "").replace(/\/$/, "");

  console.log("[call] Sending incoming-call push:", {
    receiverId,
    callType,
    callId,
  });

  if (!ENV.FASTAPI_INTERNAL_PUSH_URL || !ENV.FASTAPI_INTERNAL_PUSH_SECRET) {
    console.warn("[call] incoming call push skipped: internal push is not configured");
    return;
  }

  try {
    const response = await axios.post(
      ENV.FASTAPI_INTERNAL_PUSH_URL,
      {
        user_id: receiverId,
        title: `Incoming ${callType} call`,
        body: `${caller.name || caller.username || "Someone"} is calling you`,
        data: {
          type: "incoming_call",
          call_id: callId,
          call_type: callType,
          caller_id: String(caller.id),
          caller_name: caller.name || caller.username || "USANEX user",
          caller_photo: caller.profile_photo ?? "",
          callee_id: String(receiverId),
          decline_url: publicUrl ? `${publicUrl}/calls/decline` : "",
          decline_token: declineToken(callId, Number(caller.id), receiverId),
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

    console.log("[call] Incoming-call push accepted:", {
      receiverId,
      status: response.status,
    });
  } catch (error) {
    console.error("[call] Incoming-call push request failed:", error);
    throw error;
  }
}

export async function pushCallCancelled(
  receiverId: number,
  callId: string | undefined
) {
  if (!callId) return;
  if (!ENV.FASTAPI_INTERNAL_PUSH_URL || !ENV.FASTAPI_INTERNAL_PUSH_SECRET) return;

  try {
    await axios.post(
      ENV.FASTAPI_INTERNAL_PUSH_URL,
      {
        user_id: receiverId,
        title: "Call ended",
        body: "",
        data: { type: "call_cancelled", call_id: callId },
      },
      {
        timeout: 8000,
        headers: {
          "x-internal-secret": ENV.FASTAPI_INTERNAL_PUSH_SECRET,
          "content-type": "application/json",
        },
      }
    );
  } catch (error: any) {
    // 404 (no Android device) is normal here.
    console.warn("[call] cancel push failed:", error?.response?.status ?? error?.message);
  }
}
