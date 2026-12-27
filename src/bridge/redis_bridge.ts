// src/bridge/redis_bridge.ts
//
// Forwards FastAPI-published broadcast events from Redis pub/sub
// into Socket.IO user rooms.
//
// Contract:
//   channel : usanex:ws:broadcast
//   payload : { scope?: string; receiver_id: number; payload?: object }
//
// FastAPI publishes to this channel; Node relays `payload` to
// room `user:<receiver_id>` as event `ws:event`.
// =========================================================
import type { Server } from "socket.io";
import { redisSub, keys, userRoom } from "../redis/index.js";

interface WsPayload {
  scope?: string;
  receiver_id?: number;
  payload?: Record<string, unknown>;
}

const WS_EVENT = "ws:event";

function isValidReceiver(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
  );
}

function parsePayload(raw: string): WsPayload | null {
  try {
    const data = JSON.parse(raw) as WsPayload;
    if (!data || typeof data !== "object") return null;
    return data;
  } catch {
    return null;
  }
}

function dispatch(io: Server, data: WsPayload): void {
  const receiverId = data.receiver_id;
  if (!isValidReceiver(receiverId)) return;

  const payload = data.payload ?? {};
  io.to(userRoom(receiverId)).emit(WS_EVENT, payload);
}

export function startRedisBridge(io: Server): void {
  const channel = keys.wsBroadcast;

  redisSub.subscribe(channel).catch((err) => {
    console.error("[bridge] subscribe failed", err);
  });

  redisSub.on("message", (incomingChannel: string, raw: string) => {
    if (incomingChannel !== channel) return;

    const data = parsePayload(raw);
    if (!data) {
      console.warn("[bridge] invalid JSON from Redis");
      return;
    }

    dispatch(io, data);
  });

  console.log("[bridge] listening on", channel);
}

export function stopRedisBridge(): void {
  const channel = keys.wsBroadcast;

  redisSub.unsubscribe(channel).catch((err) => {
    console.warn("[bridge] unsubscribe failed", err);
  });

  redisSub.removeAllListeners("message");
}
