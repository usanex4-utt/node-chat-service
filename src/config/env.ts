// src/config/env.ts
// All environment-derived configuration in one place.

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

export const ENV = {
  FASTAPI_URL: trimTrailingSlash(
    process.env.FASTAPI_URL || "https://usanex-backendapps.onrender.com"
  ),
  FASTAPI_ME_ENDPOINT: "/api/auth/me",
  FASTAPI_TIMEOUT_MS: 10_000,

  FASTAPI_INTERNAL_PUSH_URL:
    process.env.FASTAPI_INTERNAL_PUSH_URL || "",
  FASTAPI_INTERNAL_PUSH_SECRET:
    process.env.FASTAPI_INTERNAL_PUSH_SECRET || "",

  // Web app opened when a browser notification is clicked.
  WEB_APP_URL: trimTrailingSlash(
    process.env.WEB_APP_URL || "https://uxanexapps.vercel.app"
  ),

  JWT_SECRET: process.env.JWT_SECRET?.trim() || "",

  // Optional: lets chat history hand out fresh links for chat media.
  SUPABASE_URL: trimTrailingSlash(process.env.SUPABASE_URL?.trim() || ""),
  SUPABASE_SERVICE_ROLE_KEY:
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "",

  REDIS_URL: process.env.REDIS_URL || "redis://127.0.0.1:6379",
  DATABASE_URL: process.env.DATABASE_URL || "",

  // Set automatically by Render; used for self-ping and the decline link.
  RENDER_EXTERNAL_URL: trimTrailingSlash(
    process.env.RENDER_EXTERNAL_URL || ""
  ),

  PORT: Number(process.env.PORT) || 3000,
} as const;
