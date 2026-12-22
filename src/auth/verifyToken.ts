// src/auth/verifyToken.ts
// Single auth path: JWT (local) -> FastAPI /api/auth/me.
import jwt from "jsonwebtoken";
import { ENV } from "../config/env.js";

function extractUserId(data: any): number | null {
  const rawUserId =
    data?.user?.id ??
    data?.user?.user_id ??
    data?.id ??
    data?.user_id;

  const userId = Number(rawUserId);
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;
  return userId;
}

function verifyJwtToken(token: string): number | null {
  if (!ENV.JWT_SECRET) return null;
  if (token.split(".").length !== 3) return null;

  try {
    const decoded = jwt.verify(token, ENV.JWT_SECRET);
    if (!decoded || typeof decoded !== "object") return null;
    return extractUserId({
      userId: (decoded as any).userId,
      id: (decoded as any).id,
      user_id: (decoded as any).user_id,
      sub: (decoded as any).sub,
    });
  } catch {
    return null;
  }
}

async function verifyFastApiSession(token: string): Promise<number> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    ENV.FASTAPI_TIMEOUT_MS
  );

  try {
    const response = await fetch(
      `${ENV.FASTAPI_URL}${ENV.FASTAPI_ME_ENDPOINT}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Cookie: `usanex_session=${encodeURIComponent(token)}`,
          "x-session-token": token,
          Accept: "application/json",
        },
        signal: controller.signal,
      }
    );

    if (!response.ok) {
      console.warn(
        `[auth] FastAPI verification rejected: HTTP ${response.status}`
      );
      throw new Error("Unauthorized");
    }

    const data = await response.json();
    const userId = extractUserId(data);
    if (!userId) throw new Error("Unauthorized");
    console.log(`[auth] User verified by FastAPI: ${userId}`);
    return userId;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      console.error("[auth] FastAPI verification timed out");
    } else if (
      error instanceof Error &&
      error.message !== "Unauthorized"
    ) {
      console.error("[auth] FastAPI verification failed:", error.message);
    }
    throw new Error("Unauthorized");
  } finally {
    clearTimeout(timeout);
  }
}

export async function verifyToken(token: string): Promise<number> {
  if (!token || typeof token !== "string" || token.length > 8192) {
    throw new Error("Unauthorized");
  }
  const normalized = token.trim();
  if (!normalized) throw new Error("Unauthorized");

  const jwtUserId = verifyJwtToken(normalized);
  if (jwtUserId !== null) return jwtUserId;

  return verifyFastApiSession(normalized);
}