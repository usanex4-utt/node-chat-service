import { randomUUID } from "node:crypto";
import type { Namespace, Socket } from "socket.io";
import type { AuthedUser } from "../auth/session.js";
import { requireConnected } from "../chat/chat.access.js";
import { userRoom } from "../redis/index.js";

const MAX = 8;
type Member = { socketId: string; name: string };
type Room = { type: "audio" | "video"; allowed: Set<number>; members: Map<number, Member> };
// In memory: run a single instance of this service.
const rooms = new Map<string, Room>();

export function registerGroupEvents(nsp: Namespace, socket: Socket, user: AuthedUser): void {
  const leave = (roomId: string) => {
    const room = rooms.get(roomId);
    if (room?.members.get(user.id)?.socketId !== socket.id) return;
    room.members.delete(user.id);
    for (const m of room.members.values()) nsp.to(m.socketId).emit("group:peer-left", { id: user.id });
    if (!room.members.size) rooms.delete(roomId);
  };

  socket.on("group:create", async (p, ack) => {
    try {
      const ids = [...new Set<number>((p?.ids ?? []).map(Number))]
        .filter((id) => Number.isSafeInteger(id) && id > 0 && id !== user.id)
        .slice(0, MAX - 1);
      const ok: number[] = [];
      for (const id of ids) if (await requireConnected(user.id, id)) ok.push(id);
      if (!ok.length) return ack?.({ error: "No contacts selected" });
      const roomId = randomUUID();
      const type = p.type === "video" ? "video" : "audio";
      rooms.set(roomId, { type, allowed: new Set([user.id, ...ok]), members: new Map() });
      setTimeout(() => !rooms.get(roomId)?.members.size && rooms.delete(roomId), 60_000);
      const upgradeFrom = Number(p.upgradeFrom);
      for (const id of ok)
        nsp.to(userRoom(id)).emit("group:incoming", { roomId, type, fromId: user.id, fromName: user.name, upgrade: id === upgradeFrom });
      ack?.({ roomId, upgrade: ok.includes(upgradeFrom) });
    } catch (error) {
      console.error("[group:create]", error);
      ack?.({ error: "Could not start group call" });
    }
  });

  // Any member can add more contacts to a running call.
  socket.on("group:invite", async (p, ack) => {
    try {
      const roomId = p?.roomId;
      const room = rooms.get(roomId);
      if (room?.members.get(user.id)?.socketId !== socket.id) return ack?.({ error: "Call ended" });
      const ids = [...new Set<number>((p?.ids ?? []).map(Number))]
        .filter((id) => Number.isSafeInteger(id) && id > 0 && id !== user.id && !room.members.has(id))
        .slice(0, MAX - room.members.size);
      const ok: number[] = [];
      for (const id of ids) if (await requireConnected(user.id, id)) ok.push(id);
      if (!ok.length) return ack?.({ error: "No contacts selected" });
      for (const id of ok) {
        room.allowed.add(id);
        nsp.to(userRoom(id)).emit("group:incoming", { roomId, type: room.type, fromId: user.id, fromName: user.name });
      }
      ack?.({ ok: true });
    } catch (error) {
      console.error("[group:invite]", error);
      ack?.({ error: "Could not add people" });
    }
  });

  socket.on("group:join", (p, ack) => {
    const room = rooms.get(p?.roomId);
    if (!room?.allowed.has(user.id)) return ack?.({ error: "Call ended" });
    if (!room.members.has(user.id) && room.members.size >= MAX) return ack?.({ error: "Call is full (8)" });
    const peers = [...room.members].filter(([id]) => id !== user.id).map(([id, m]) => ({ id, name: m.name }));
    room.members.set(user.id, { socketId: socket.id, name: user.name });
    ack?.({ type: room.type, peers });
  });

  socket.on("group:signal", (p) => {
    const room = rooms.get(p?.roomId);
    const to = room?.members.get(Number(p?.to));
    if (!to || room?.members.get(user.id)?.socketId !== socket.id) return;
    nsp.to(to.socketId).emit("group:signal", { from: user.id, name: user.name, data: p.data });
  });

  socket.on("group:leave", (p) => leave(p?.roomId));
  socket.on("disconnect", () => {
    for (const roomId of rooms.keys()) leave(roomId);
  });
}
