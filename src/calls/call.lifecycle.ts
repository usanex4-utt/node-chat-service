// Everything after setup: heartbeat, reject, end, re-sync and disconnect.
import type { Namespace } from "socket.io";
import { redis, userRoom } from "../redis/index.js";
import {
  CALL_RING_TIMEOUT,
  callPairKey,
  callUserKey,
} from "../config/constants.js";
import type { CallState } from "../chat/chat.types.js";
import { isValidPeer } from "../utils/validate.js";
import { refreshCall } from "./call.state.js";
import { terminateCall } from "./call.history.js";

export async function handleCallHeartbeat(
  nsp: Namespace,
  userId: number,
  payload: { to?: number }
): Promise<void> {
  const peerId = Number(payload?.to);
  if (!isValidPeer(peerId, userId)) return;

  try {
    if (await refreshCall(userId, peerId)) return;

    const call = await terminateCall(nsp, userId, peerId, "cancelled");
    if (call) {
      nsp.to(userRoom(peerId)).emit("call:ended", { from: userId });
      nsp.to(userRoom(userId)).emit("call:ended", { from: peerId });
    }
  } catch (error) {
    console.error("[call:heartbeat]", error);
  }
}

export async function handleCallReject(
  nsp: Namespace,
  userId: number,
  payload: { to?: number }
): Promise<void> {
  try {
    const peerId = Number(payload?.to);
    if (!isValidPeer(peerId, userId)) return;

    const call = await terminateCall(nsp, userId, peerId, "rejected");
    if (call) nsp.to(userRoom(peerId)).emit("call:rejected", { from: userId });
  } catch (error) {
    console.error("[call:reject]", error);
  }
}

export async function handleCallEnd(
  nsp: Namespace,
  userId: number,
  payload: { to?: number }
): Promise<void> {
  try {
    const peerId = Number(payload?.to);
    if (!isValidPeer(peerId, userId)) return;

    const call = await terminateCall(nsp, userId, peerId, "cancelled");
    if (call) nsp.to(userRoom(peerId)).emit("call:ended", { from: userId });
  } catch (error) {
    console.error("[call:end]", error);
  }
}

async function readCall(
  userId: number,
  peerId: number
): Promise<CallState | null> {
  const raw = await redis.get(callPairKey(userId, peerId));
  return raw ? (JSON.parse(raw) as CallState) : null;
}

const isRingingFor = (call: CallState | null, userId: number): boolean =>
  call?.status === "ringing" && Number(call.calleeId) === Number(userId);

/**
 * Re-deliver a still-ringing call to a callee that connected after
 * `call:initiate` (app opened from the lock screen / push notification).
 */
export async function handleCallSync(
  userId: number,
  emit: (event: string, payload: unknown) => void
): Promise<void> {
  try {
    const peerId = Number(await redis.get(callUserKey(userId)));
    if (!Number.isSafeInteger(peerId) || peerId <= 0) return;

    const call = await readCall(userId, peerId);
    if (!call || !isRingingFor(call, userId)) return;

    const elapsed = (Date.now() - Number(call.startedAt)) / 1000;
    const remaining = Math.floor(CALL_RING_TIMEOUT - elapsed);
    if (remaining <= 0) return;

    emit("call:incoming", {
      from: Number(call.callerId),
      fromName: call.callerName || "USANEX user",
      fromPhoto: call.callerPhoto ?? null,
      callType: call.callType,
      callId: call.callId,
      ringTimeout: remaining,
    });
  } catch (error) {
    console.error("[call:sync]", error);
  }
}

/** The callee's device got the call: the caller can switch Calling -> Ringing. */
export async function handleCallRinging(
  nsp: Namespace,
  userId: number,
  payload: { to?: number }
): Promise<void> {
  try {
    const peerId = Number(payload?.to);
    if (!isValidPeer(peerId, userId)) return;

    const call = await readCall(userId, peerId);
    if (!isRingingFor(call, userId)) return;

    nsp.to(userRoom(peerId)).emit("call:ringing", { from: userId });
  } catch (error) {
    console.error("[call:ringing]", error);
  }
}

/** Ends the user's active call once their last socket has gone. */
export async function endCallOnDisconnect(
  nsp: Namespace,
  userId: number
): Promise<void> {
  const peerId = Number(
    await redis.get(callUserKey(userId)).catch(() => null)
  );
  if (!(peerId > 0)) return;

  // A locked/backgrounded callee often loses its socket while still being
  // rung through FCM, so a ringing call must survive the callee dropping.
  const call = await readCall(userId, peerId).catch(() => null);
  if (isRingingFor(call, userId)) return;

  const ended = await terminateCall(nsp, userId, peerId, "cancelled").catch(
    () => null
  );
  if (ended) nsp.to(userRoom(peerId)).emit("call:ended", { from: userId });
}
