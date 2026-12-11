// src/utils/verifyToken.ts
import jwt from "jsonwebtoken";

const JWT_SECRET = process.env.JWT_SECRET || "your-secret-key-change-this";
const FASTAPI_URL = (process.env.FASTAPI_URL || "https://usanex-backendapps.onrender.com").replace(/\/$/, "");
const FASTAPI_ME_ENDPOINT = "/api/auth/me";

export async function verifyToken(token: string): Promise<number> {
  if (!token || typeof token !== "string") {
    throw new Error("Unauthorized");
  }

  // First try JWT verification. If the app uses a FastAPI session token,
  // continue to the API verification below instead of rejecting it here.
  if (token.split(".").length === 3) {
    try {
      const decoded = jwt.verify(token, JWT_SECRET) as any;
      const jwtUserId =
        decoded?.userId || decoded?.id || decoded?.user_id || decoded?.sub;
      const numericJwtUserId = Number(jwtUserId);

      if (Number.isSafeInteger(numericJwtUserId) && numericJwtUserId > 0) {
        return numericJwtUserId;
      }
    } catch (error: any) {
      console.warn("[Socket Auth] JWT verification did not match; trying FastAPI session verification.");
    }
  }

  // Verify the same session cookie used by the UtaNexa FastAPI backend.
  const response = await fetch(`${FASTAPI_URL}${FASTAPI_ME_ENDPOINT}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Cookie: `usanex_session=${encodeURIComponent(token)}`,
      "x-session-token": token,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error(`[Socket Auth] FastAPI verification failed (${response.status}):`, errorText);
    throw new Error("Unauthorized");
  }

  const data = await response.json();
  const userId = data?.user?.id ?? data?.user?.user_id ?? data?.id ?? data?.user_id;
  const numericUserId = Number(userId);

  if (!Number.isSafeInteger(numericUserId) || numericUserId <= 0) {
    console.error("[Socket Auth] FastAPI response did not contain a valid user ID.");
    throw new Error("Unauthorized");
  }

  console.log("[Socket Auth] User verified by FastAPI:", numericUserId);
  return numericUserId;
}
