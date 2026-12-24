import { loadConfig } from './config.js';

export class AidmpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

let workerId = null;
/** After aidmp_connect, every request carries the worker id so AIDMP can show this session as online. */
export const setWorkerId = (id) => {
  workerId = id;
};
export const getWorkerId = () => workerId;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One attempt. Reads URL and token from config on every call (setup may change them). */
async function request(method, path, body, timeoutMs) {
  const { apiUrl, token } = loadConfig();
  const headers = { Accept: 'application/json' };
  if (workerId) headers['X-AIDMP-Worker'] = workerId;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(apiUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AidmpError(0, `Cannot reach AIDMP at ${apiUrl} (${err.cause?.code ?? err.name}). Run aidmp_setup or aidmp_status first.`);
  }
  if (res.status === 204) return null;
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const e = json?.error;
    const detail = e?.details?.map?.((d) => `${d.path}: ${d.message}`).join('; ');
    throw new AidmpError(res.status, `${e?.message ?? `HTTP ${res.status}`}${detail ? ` (${detail})` : ''}`, e?.details);
  }
  return json?.data;
}

/**
 * Minimal REST client for the AIDMP API.
 *
 * `retries` re-tries when AIDMP cannot be reached at all (it is restarting, or the computer just woke up), waiting
 * `retryDelayMs` between attempts. Only opt in for calls that are safe to repeat (reads and long-polls). An answer from
 * AIDMP, even an error, is never retried.
 */
export async function api(method, path, body, { timeoutMs = 30_000, retries = 0, retryDelayMs = 5_000 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request(method, path, body, timeoutMs);
    } catch (err) {
      if (!(err instanceof AidmpError) || err.status !== 0 || attempt >= retries) throw err;
      await sleep(retryDelayMs);
    }
  }
}

export async function isHealthy() {
  const { apiUrl } = loadConfig();
  try {
    const res = await fetch(`${apiUrl}/health`, { signal: AbortSignal.timeout(3000) });
    const json = await res.json();
    return res.ok && json?.status === 'ok';
  } catch {
    return false;
  }
}
