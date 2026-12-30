import { randomUUID } from "node:crypto";
import type { Namespace, Socket } from "socket.io";
import type { AuthedUser } from "../auth/session.js";
import { requireConnected } from "../chat/chat.access.js";
import { userRoom } from "../redis/index.js";
import { CALL_RING_TIMEOUT } from "../config/constants.js";
import { pushCallCancelled, pushGroupInvite } from "../push/push.service.js";

const MAX = 8;
type Member = { socketId: string; name: string };
type Invite = { fromId: number; fromName: string; status: "calling" | "ringing"; timer: NodeJS.Timeout };
type Room = {
  type: "audio" | "video";
  allowed: Set<number>;
  members: Map<number, Member>;
  pending: Map<number, Invite>;
};
// In memory: run a single instance of this service.
const rooms = new Map<string, Room>();

/** Tells everyone in the call what an invited person's phone is doing. */
function tellMembers(nsp: Namespace, roomId: string, room: Room, id: number, status: string): void {
  for (const m of room.members.values()) nsp.to(m.socketId).emit("group:invitee", { roomId, id, status });
}

/** Stops ringing one invited person. */
function endInvite(nsp: Namespace, roomId: string, room: Room, id: number, status: string): void {
  const invite = room.pending.get(id);
  if (!invite) return;
  clearTimeout(invite.timer);
  room.pending.delete(id);
  nsp.to(userRoom(id)).emit("group:cancelled", { roomId });
  void pushCallCancelled(id, roomId);
  tellMembers(nsp, roomId, room, id, status);
}

function closeRoom(nsp: Namespace, roomId: string): void {
  const room = rooms.get(roomId);
  if (!room) return;
  for (const id of [...room.pending.keys()]) endInvite(nsp, roomId, room, id, "missed");
  rooms.delete(roomId);
}

function incoming(roomId: string, room: Room, invite: Invite, upgrade: boolean) {
  return { roomId, type: room.type, fromId: invite.fromId, fromName: invite.fromName, upgrade };
}

function ring(nsp: Namespace, roomId: string, room: Room, id: number, from: AuthedUser, upgrade: boolean): void {
  clearTimeout(room.pending.get(id)?.timer);
  const invite: Invite = {
    fromId: from.id,
    fromName: from.name,
    status: "calling",
    timer: setTimeout(() => endInvite(nsp, roomId, room, id, "missed"), CALL_RING_TIMEOUT * 1000),
  };
  room.allowed.add(id);
  room.pending.set(id, invite);
  nsp.to(userRoom(id)).emit("group:incoming", incoming(roomId, room, invite, upgrade));
  tellMembers(nsp, roomId, room, id, invite.status);
  // The person being moved over from a 1:1 call is already in the app.
  if (!upgrade)
    void pushGroupInvite(from, id, room.type, roomId).catch((error) =>
      console.warn("[group] invite push failed:", error?.message)
    );
}

export function registerGroupEvents(nsp: Namespace, socket: Socket, user: AuthedUser): void {
  const leave = (roomId: string) => {
    const room = rooms.get(roomId);
    if (room?.members.get(user.id)?.socketId !== socket.id) return;
    room.members.delete(user.id);
    for (const m of room.members.values()) nsp.to(m.socketId).emit("group:peer-left", { id: user.id });
    if (!room.members.size) closeRoom(nsp, roomId);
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
      const room: Room = { type, allowed: new Set([user.id]), members: new Map(), pending: new Map() };
      rooms.set(roomId, room);
      setTimeout(() => !rooms.get(roomId)?.members.size && closeRoom(nsp, roomId), 60_000);
      const upgradeFrom = Number(p.upgradeFrom);
      for (const id of ok) ring(nsp, roomId, room, id, user, id === upgradeFrom);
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
        .filter((id) => Number.isSafeInteger(id) && id > 0 && id !== user.id && !room.members.has(id) && !room.pending.has(id))
        .slice(0, Math.max(0, MAX - room.members.size - room.pending.size));
      const ok: number[] = [];
      for (const id of ids) if (await requireConnected(user.id, id)) ok.push(id);
      if (!ok.length) return ack?.({ error: "No contacts selected" });
      for (const id of ok) ring(nsp, roomId, room, id, user, false);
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
    endInvite(nsp, p.roomId, room, user.id, "joined");
    const pending = [...room.pending].map(([id, i]) => ({ id, status: i.status }));
    ack?.({ type: room.type, peers, pending });
  });

  socket.on("group:ringing", (p) => {
    const room = rooms.get(p?.roomId);
    const invite = room?.pending.get(user.id);
    if (!room || !invite) return;
    invite.status = "ringing";
    tellMembers(nsp, p.roomId, room, user.id, invite.status);
  });

  socket.on("group:decline", (p) => {
    const room = rooms.get(p?.roomId);
    if (room) endInvite(nsp, p.roomId, room, user.id, p.busy ? "busy" : "declined");
  });

  // Sent when the app connects or returns to the front: ring again.
  socket.on("call:sync", () => {
    for (const [roomId, room] of rooms) {
      const invite = room.pending.get(user.id);
      if (invite) socket.emit("group:incoming", incoming(roomId, room, invite, false));
    }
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
