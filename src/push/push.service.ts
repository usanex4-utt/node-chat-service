import { ENV } from "../config/env.js";
import { presence } from "../presence/presence.service.js";
import { declineToken } from "../calls/call.token.js";
import type { AuthedUser } from "../auth/session.js";
import { isPushConfigured, sendPush } from "./push.client.js";

export async function pushIfOffline(
  sender: AuthedUser,
  receiverId: number,
  content: string,
  mediaType: string | null,
  messageId: number
): Promise<void> {
  // A locked or backgrounded phone still counts as online for a while, so
  // Android is always pushed (the app stays silent if it is on screen).
  // Web / iOS are only pushed when the user is offline.
  const online = await presence.isOnline(receiverId);
  if (!isPushConfigured()) return;

  const body =
    content.trim() || (mediaType ? `Sent a ${mediaType}` : "New message");

  await sendPush({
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
  });
}

export async function pushReactionIfOffline(
  actor: AuthedUser,
  recipientId: number,
  messageId: number,
  emoji: string
): Promise<void> {
  if (await presence.isOnline(recipientId)) return;
  if (!isPushConfigured()) return;

  await sendPush({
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
  });
}

export async function pushIncomingCall(
  caller: AuthedUser,
  receiverId: number,
  callType: "audio" | "video",
  callId: string
): Promise<void> {
  if (!isPushConfigured()) {
    console.warn("[call] incoming push skipped: push is not configured");
    return;
  }

  const publicUrl = ENV.RENDER_EXTERNAL_URL;

  await sendPush({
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
  });
}

export async function pushCallCancelled(
  receiverId: number,
  callId: string | undefined
): Promise<void> {
  if (!callId || !isPushConfigured()) return;

  try {
    await sendPush({
      user_id: receiverId,
      title: "Call ended",
      body: "",
      data: { type: "call_cancelled", call_id: callId },
    });
  } catch (error: any) {
    // 404 (no Android device) is normal here.
    console.warn(
      "[call] cancel push failed:",
      error?.response?.status ?? error?.message
    );
  }
}
