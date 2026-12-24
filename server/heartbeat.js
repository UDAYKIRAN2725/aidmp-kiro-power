import { api, getWorkerId, setWorkerId } from './api.js';

/** Seconds between heartbeats. AIDMP treats a session as offline after three missed beats. */
export const heartbeatSec = () => {
  const n = Number(process.env.AIDMP_HEARTBEAT_SEC ?? 30);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 30;
};

let timer = null;

export function stopHeartbeat() {
  if (timer) clearInterval(timer);
  timer = null;
}

/**
 * Pings AIDMP on a timer for as long as this MCP server process lives, which is as long as the Kiro session.
 * AIDMP can then tell "the session is gone" from "the model is busy thinking", and recovers the job only in the first case.
 *
 * `registration` is what was sent to /workers/register, so the session can register again if its entry was removed.
 */
export function startHeartbeat(registration) {
  stopHeartbeat();
  const sec = heartbeatSec();
  timer = setInterval(async () => {
    const id = getWorkerId();
    if (!id) return;
    try {
      await api('POST', `/workers/${id}/heartbeat`, undefined, { timeoutMs: 10_000 });
    } catch (err) {
      if (err?.status === 404) {
        // The user removed this session in AIDMP (or the database was reset). Come back as the same session.
        try {
          const worker = await api('POST', '/workers/register', { ...registration, heartbeatSec: sec }, { timeoutMs: 10_000 });
          setWorkerId(worker.id);
        } catch {
          /* try again on the next beat */
        }
      }
      // Anything else (AIDMP restarting, no network): stay quiet and try again on the next beat.
    }
  }, sec * 1000);
  timer.unref(); // never keeps the process alive on its own
}
