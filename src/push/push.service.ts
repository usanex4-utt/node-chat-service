import { ENV } from "../config/env.js";
import { declineToken } from "../calls/call.token.js";
import type { AuthedUser } from "../auth/session.js";
import { isPushConfigured, sendPush } from "./push.client.js";

/**
 * Sent to every device, even when the receiver counts as online: a hidden
 * browser tab or a locked phone still needs the notification. Each client
 * stays silent while it is on screen.
 */
export async function pushNewMessage(
  sender: AuthedUser,
  receiverId: number,
  content: string,
  mediaType: string | null,
  messageId: number
): Promise<void> {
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
      sender_name: sender.name || sender.username || "",
      sender_photo: sender.profile_photo ?? "",
      sender_user_id: sender.user_id,
      url: chatUrl(sender),
    },
  });
}

export async function pushReaction(
  actor: AuthedUser,
  recipientId: number,
  messageId: number,
  emoji: string
): Promise<void> {
  if (!isPushConfigured()) return;

  await sendPush({
    user_id: recipientId,
    title: `${actor.name} reacted to your message`,
    body: emoji,
    data: {
      type: "message_reaction",
      message_id: String(messageId),
      sender_id: String(actor.id),
      sender_name: actor.name || actor.username || "",
      sender_photo: actor.profile_photo ?? "",
      sender_user_id: actor.user_id,
      peer_id: String(actor.id),
      emoji,
      url: chatUrl(actor),
    },
  });
}

function chatUrl(peer: AuthedUser): string {
  return `${ENV.WEB_APP_URL}/chat/${encodeURIComponent(peer.user_id || peer.id)}`;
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

/**
 * Rings an invited person whose app is closed or in the background. Reuses the
 * native incoming-call notification, with the room id as the call id.
 */
export async function pushGroupInvite(
  caller: AuthedUser,
  receiverId: number,
  callType: "audio" | "video",
  roomId: string
): Promise<void> {
  if (!isPushConfigured()) return;

  const name = caller.name || caller.username || "USANEX user";

  await sendPush({
    user_id: receiverId,
    title: `Incoming group ${callType} call`,
    body: `${name} is calling you`,
    data: {
      type: "incoming_call",
      android_only: "true",
      call_id: roomId,
      call_type: callType,
      caller_id: String(caller.id),
      caller_name: `${name} (group)`,
      caller_photo: caller.profile_photo ?? "",
      callee_id: String(receiverId),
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
