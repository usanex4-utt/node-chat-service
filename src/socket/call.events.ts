import type { Namespace, Socket } from "socket.io";
import type { AuthedUser } from "../auth/session.js";
import { handleCallAccept, handleCallInitiate } from "../calls/call.signaling.js";
import {
  handleCallEnd,
  handleCallHeartbeat,
  handleCallReject,
  handleCallRinging,
  handleCallSync,
} from "../calls/call.lifecycle.js";
import { relayCallSignal } from "../calls/call.relay.js";
import { getCallHistory } from "../calls/call.history.js";
import { registerGroupEvents } from "../calls/group.js";
import { toAck } from "../utils/ack.js";

const SIGNALS = [
  ["webrtc:offer", "offer"],
  ["webrtc:answer", "answer"],
  ["webrtc:ice-candidate", "candidate"],
] as const;

export function registerCallEvents(
  nsp: Namespace,
  socket: Socket,
  user: AuthedUser
): void {
  registerGroupEvents(nsp, socket, user);
  socket.on("call:initiate", (p, ack) => {
    void handleCallInitiate(nsp, user, p, toAck(ack));
  });
  socket.on("call:sync", () => {
    void handleCallSync(user.id, (event, payload) => {
      socket.emit(event, payload);
    });
  });
  socket.on("call:accept", (p, ack) => {
    void handleCallAccept(nsp, user.id, p, toAck(ack));
  });
  socket.on("call:heartbeat", (p) => {
    void handleCallHeartbeat(nsp, user.id, p);
  });
  socket.on("call:ringing", (p) => {
    void handleCallRinging(nsp, user.id, p);
  });
  socket.on("call:reject", (p) => {
    void handleCallReject(nsp, user.id, p);
  });
  socket.on("call:end", (p) => {
    void handleCallEnd(nsp, user.id, p);
  });

  socket.on("call:history", async (payload, ack) => {
    const reply = toAck(ack);
    try {
      const items = await getCallHistory(user.id, payload?.limit);
      reply?.({ status: "ok", items });
    } catch (error) {
      console.error("[call] history fetch failed:", error);
      reply?.({
        status: "error",
        message: "Could not load call history.",
        items: [],
      });
    }
  });

  for (const [event, dataKey] of SIGNALS) {
    socket.on(event, (p) => {
      void relayCallSignal(nsp, user.id, p, event, dataKey);
    });
  }
}
