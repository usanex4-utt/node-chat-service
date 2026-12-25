// src/calls/call.decline.ts
// Lets the Android notification "Decline" button reject a call while the app
// is closed. Authorised by an HMAC that only the callee receives in the push.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Namespace } from "socket.io";
import { ENV } from "../config/env.js";
import { callPairKey } from "../config/constants.js";
import { redis, userRoom } from "../redis/index.js";
import type { CallState } from "../chat/chat.types.js";
import { terminateCall } from "./call.history.js";

export function declineToken(
  callId: string,
  callerId: number,
  calleeId: number
): string {
  return createHmac("sha256", ENV.FASTAPI_INTERNAL_PUSH_SECRET || "")
    .update(`decline:${callId}:${callerId}:${calleeId}`)
    .digest("hex");
}

export async function declineCall(
  nsp: Namespace,
  body: any
): Promise<number> {
  const callId = String(body?.callId ?? "");
  const callerId = Number(body?.callerId);
  const calleeId = Number(body?.calleeId);
  const token = Buffer.from(String(body?.token ?? ""));

  if (
    !ENV.FASTAPI_INTERNAL_PUSH_SECRET ||
    !callId ||
    !Number.isSafeInteger(callerId) ||
    !Number.isSafeInteger(calleeId)
  ) return 400;

  const expected = Buffer.from(declineToken(callId, callerId, calleeId));
  if (token.length !== expected.length || !timingSafeEqual(token, expected))
    return 403;

  const raw = await redis.get(callPairKey(callerId, calleeId));
  if (!raw) return 410;
  const call = JSON.parse(raw) as CallState;
  if (call.callId !== callId || call.status !== "ringing") return 410;

  const ended = await terminateCall(nsp, calleeId, callerId, "rejected");
  if (!ended) return 410;

  nsp.to(userRoom(callerId)).emit("call:rejected", { from: calleeId });
  nsp.to(userRoom(calleeId)).emit("call:ended", { from: callerId });
  return 204;
}
