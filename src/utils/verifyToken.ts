// src/utils/verifyToken.ts
import jwt from "jsonwebtoken";

const JWT_SECRET = process.env.JWT_SECRET || "your-secret-key-change-this";

export async function verifyToken(token: string): Promise<number> {
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as { userId?: number; id?: number };
    const userId = decoded.userId || decoded.id;

    if (!userId) {
      throw new Error("Invalid token payload");
    }
    return Number(userId);
  } catch (error) {
    throw new Error("Unauthorized");
  }
}