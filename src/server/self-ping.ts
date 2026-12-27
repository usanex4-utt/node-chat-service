// Keeps the Render service awake by calling its own health endpoint.
import { ENV } from "../config/env.js";

const INTERVAL_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 20_000;

async function ping(url: string): Promise<void> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) console.error(`[self-ping] HTTP ${response.status}`);
  } catch (error) {
    console.error("[self-ping] Failed:", error);
  }
}

/** Returns a function that stops the pinging. */
export function startSelfPing(): () => void {
  if (!ENV.RENDER_EXTERNAL_URL) {
    console.warn("[self-ping] RENDER_EXTERNAL_URL not configured");
    return () => {};
  }

  const url = `${ENV.RENDER_EXTERNAL_URL}/health`;
  void ping(url);
  const timer = setInterval(() => void ping(url), INTERVAL_MS);
  console.log("[self-ping] Started - every 10 minutes");

  return () => clearInterval(timer);
}
