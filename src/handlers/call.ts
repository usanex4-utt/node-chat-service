// src/handlers/call.ts
import type { Server, Socket } from "socket.io";

export function registerCallHandlers(
  io: Server,
  socket: Socket,
  userId: number
) {
  const relay = (event: string, toUserId: number, payload: object) => {
    io.to(`user:${toUserId}`).emit(event, { fromUserId: userId, ...payload });
  };

  socket.on("call:invite", ({ toUserId, mode, callerName, channel }) => {
    relay("call:incoming", Number(toUserId), { mode, callerName, channel });
  });

  socket.on("call:accept", ({ toUserId }) => {
    relay("call:accepted", Number(toUserId), {});
  });

  socket.on("call:reject", ({ toUserId }) => {
    relay("call:rejected", Number(toUserId), {});
  });

  socket.on("call:end", ({ toUserId }) => {
    relay("call:ended", Number(toUserId), {});
  });
}