// src/utils/verifyToken.ts
import jwt from "jsonwebtoken";

const JWT_SECRET = process.env.JWT_SECRET || "your-secret-key-change-this";
const FASTAPI_URL = process.env.FASTAPI_URL || "http://127.0.0.1:8000";

// ✅ FIX: Sahi endpoint yahan daala hai
const FASTAPI_ME_ENDPOINT = "/api/auth/me"; 

export async function verifyToken(token: string): Promise<number> {
  try {
    // 1. Agar token JWT format me hai
    if (token.split(".").length === 3) {
      const decoded = jwt.verify(token, JWT_SECRET) as any;
      const userId = decoded.userId || decoded.id || decoded.sub || decoded.user_id;
      if (userId) return Number(userId);
    }

    // 2. FastAPI Verification (Session Token)
    console.log(`🔍 FastAPI se verify kar rahe hain: ${FASTAPI_URL}${FASTAPI_ME_ENDPOINT}`);

    const response = await fetch(`${FASTAPI_URL}${FASTAPI_ME_ENDPOINT}`, {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Cookie": `session_token=${token}; access_token=${token}; token=${token}`,
        "x-session-token": token,
        "Accept": "application/json"
      }
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`❌ FastAPI (${response.status}) Response:`, errorText);
      throw new Error("FastAPI rejected the token");
    }

    const data = await response.json();
    
    // FastAPI response ke hisaab se ID nikaalein (Aapka app d.user retur karta hai)
    const userId = data?.user?.id || data?.user?.user_id || data?.id || data?.user_id;
    
    if (!userId) {
      console.error("❌ FastAPI Data:", data);
      throw new Error("No user ID found in FastAPI response");
    }
    
    console.log("✅ Socket User Verified by FastAPI, ID:", userId);
    return Number(userId);

  } catch (error: any) {
    console.error("❌ Token Verification Failed:", error.message);
    throw new Error("Unauthorized");
  }
}
