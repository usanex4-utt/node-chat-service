// WebRTC offer / answer / ICE relay between two users in an accepted call.
import type { Namespace } from "socket.io";
import { userRoom } from "../redis/index.js";
import {
  CALL_SIGNAL_LIMIT,
  CALL_SIGNAL_WINDOW,
  MAX_WEBRTC_SIGNAL_BYTES,
} from "../config/constants.js";
import { rateLimit } from "../chat/chat.validation.js";
import { isValidPeer } from "../utils/validate.js";
import { refreshCall } from "./call.state.js";

const isPlainObject = (value: unknown): boolean =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

export async function relayCallSignal(
  nsp: Namespace,
  senderId: number,
  payload: any,
  eventName: string,
  dataKey: string
): Promise<void> {
  try {
    if (!isPlainObject(payload)) return;

    const peerId = Number(payload.to);
    const signal = payload[dataKey];
    if (!isValidPeer(peerId, senderId) || !isPlainObject(signal)) return;

    const allowed = await rateLimit(
      "call_signal",
      senderId,
      CALL_SIGNAL_LIMIT,
      CALL_SIGNAL_WINDOW
    );
    if (!allowed) return;

    const serialized = JSON.stringify(signal);
    if (
      !serialized ||
      Buffer.byteLength(serialized, "utf8") > MAX_WEBRTC_SIGNAL_BYTES
    )
      return;

    if (!(await refreshCall(senderId, peerId))) return;

    nsp.to(userRoom(peerId)).emit(eventName, {
      from: senderId,
      [dataKey]: signal,
    });
  } catch (error) {
    console.error(`[${eventName}] relay failed:`, error);
  }
}
