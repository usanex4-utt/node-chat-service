// src/auth/middleware.ts
import type { Socket } from "socket.io";
import type { AuthedUser } from "./session.js";
import { validateSessionToken } from "./session.js";
import { verifyToken } from "./verifyToken.js";

export interface SocketData {
  user?: AuthedUser;
  sessionToken?: string;
}

function extractToken(socket: Socket): string | undefined {
  const authToken = socket.handshake.auth?.token as string | undefined;
  const headerAuth = (
    socket.handshake.headers.authorization as string | undefined
  )
    ?.replace(/^Bearer\s+/i, "")
    .trim();
  const queryToken = socket.handshake.query?.token as string | undefined;
  return authToken || headerAuth || queryToken;
}

/**
 * Resolve user from a token:
 *  1) session table/redis (FastAPI-issued session token)
 *  2) JWT / FastAPI /api/auth/me
 */
async function resolveUser(token: string): Promise<AuthedUser | null> {
  const viaSession = await validateSessionToken(token);
  if (viaSession) return viaSession;

  try {
    const userId = await verifyToken(token);
    const { loadUserById } = await import("./session.js");
    return loadUserById(userId);
  } catch {
    return null;
  }
}

export function authMiddleware() {
  return async (
    socket: Socket,
    next: (err?: Error) => void
  ): Promise<void> => {
    try {
      const token = extractToken(socket);
      if (!token || token.length > 8192) {
        return next(new Error("unauthorized"));
      }

      const user = await resolveUser(token);
      if (!user) return next(new Error("unauthorized"));

      const data = socket.data as SocketData;
      data.user = user;
      data.sessionToken = token;
      next();
    } catch (err) {
      console.error("[auth] handshake error:", err);
      next(new Error("auth_failed"));
    }
  };
}