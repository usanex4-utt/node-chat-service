// src/chat/chat.typing.ts
import type { Namespace, Socket } from "socket.io";
import { userRoom } from "../redis/index.js";
import type { AuthedUser } from "../auth/session.js";
import type { ChatTypingPayload } from "./chat.types.js";
import { requireConnected } from "./chat.history.js";

export class TypingManager {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly nsp: Namespace) {}

  async handle(sender: AuthedUser, payload: ChatTypingPayload) {
    const peerId = Number(payload?.peerId);
    if (!Number.isSafeInteger(peerId) || peerId <= 0 || peerId === sender.id)
      return;
    if (!(await requireConnected(sender.id, peerId))) return;

    const key = `${sender.id}:${peerId}`;
    const isTyping = payload?.isTyping === true;

    const existing = this.timers.get(key);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(key);
    }

    this.nsp.to(userRoom(peerId)).emit("chat:typing", {
      userId: sender.id,
      isTyping,
    });

    if (isTyping) {
      const timer = setTimeout(() => {
        this.timers.delete(key);
        this.nsp.to(userRoom(peerId)).emit("chat:typing", {
          userId: sender.id,
          isTyping: false,
        });
      }, 5000);
      this.timers.set(key, timer);
    }
  }

  clearForUser(userId: number, nsp: Namespace) {
    for (const [key, timer] of this.timers.entries()) {
      if (key.startsWith(`${userId}:`)) {
        clearTimeout(timer);
        this.timers.delete(key);
        const peerId = Number(key.split(":")[1]);
        nsp.to(userRoom(peerId)).emit("chat:typing", {
          userId,
          isTyping: false,
        });
      }
    }
  }
}