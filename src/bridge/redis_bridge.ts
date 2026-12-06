// src/bridge/redis_bridge.ts
import type { Server } from "socket.io";
import { redisSub, keys } from "../redis.js";

interface WsPayload {
  scope?: string;
  receiver_id?: number;
  payload?: Record<string, unknown>;
}

export function startRedisBridge(io: Server): void {
  redisSub.subscribe(keys.wsBroadcast).catch((e: any) => {
    console.error("[bridge] subscribe failed", e);
  });

  redisSub.on("message", (channel: string, raw: string) => {
    if (channel !== keys.wsBroadcast) return;

    let data: WsPayload;
    try {
      data = JSON.parse(raw);
    } catch {
      console.warn("[bridge] invalid JSON from Redis");
      return;
    }

    const receiverId = data.receiver_id;
    if (typeof receiverId !== "number") return;

    const payload = data.payload ?? {};
    io.to(`user:${receiverId}`).emit("ws:event", payload);
  });

  console.log("[bridge] listening on", keys.wsBroadcast);
}