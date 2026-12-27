// Connection lifecycle: rooms, presence and event registration.
import type { Namespace, Socket } from "socket.io";
import type { SocketData } from "../auth/middleware.js";
import { presence } from "../presence/presence.service.js";
import { userRoom } from "../redis/index.js";
import { broadcastPresence } from "../chat/chat.history.js";
import { TypingManager } from "../chat/chat.typing.js";
import { endCallOnDisconnect } from "../calls/call.lifecycle.js";
import { registerCallEvents } from "./call.events.js";
import { registerChatEvents } from "./chat.events.js";

const PRESENCE_HEARTBEAT_MS = 30_000;

export function attachSocketHandlers(nsp: Namespace): void {
  const typing = new TypingManager(nsp);

  nsp.on("connection", async (socket: Socket) => {
    const user = (socket.data as SocketData).user!;
    console.log(`[chat] user ${user.username} (${user.id}) connected`);

    await socket.join(userRoom(user.id));

    // Register events before any presence work so it cannot block them.
    registerCallEvents(nsp, socket, user);
    socket.emit("connected", { userId: user.id });

    const beat = () =>
      presence.heartbeat(user.id).catch((error) => {
        console.warn("[presence] heartbeat failed:", error);
      });
    const heartbeat = setInterval(beat, PRESENCE_HEARTBEAT_MS);

    socket.on("ping", () => {
      void beat();
      socket.emit("pong");
    });

    // Kept so disconnect can wait for it; otherwise a quick disconnect could
    // decrement before the increment and leave the user stuck "online".
    const joined = (async () => {
      try {
        if (await presence.add(user.id)) {
          await broadcastPresence(nsp, user.id, true, null);
        }
      } catch (error) {
        console.error(`[presence] init failed for user ${user.id}:`, error);
      }
    })();

    registerChatEvents(nsp, socket, user, typing);

    const cleanUp = async (): Promise<void> => {
      await joined;
      const wentOffline = await presence.remove(user.id);
      const socketsLeft = await nsp.in(userRoom(user.id)).fetchSockets();
      if (socketsLeft.length > 0) return;

      await endCallOnDisconnect(nsp, user.id);
      typing.clearForUser(user.id);

      if (wentOffline && !(await presence.isOnline(user.id))) {
        const lastSeen = await presence.getLastSeen(user.id);
        await broadcastPresence(nsp, user.id, false, lastSeen);
      }
    };

    socket.on("disconnect", () => {
      clearInterval(heartbeat);
      console.log(`[chat] user ${user.username} (${user.id}) disconnected`);
      cleanUp().catch((error) =>
        console.error(`[chat] disconnect cleanup failed:`, error)
      );
    });
  });
}
