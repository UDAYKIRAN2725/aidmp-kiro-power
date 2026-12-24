#!/usr/bin/env node
/**
 * Resilience of the plugin's API client and heartbeat, against a small stub server (no AIDMP needed):
 *  - retries when AIDMP cannot be reached (it is restarting), and gives up after the limit
 *  - never retries an answer from AIDMP, even an error
 *  - the heartbeat registers the session again when AIDMP no longer knows it
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

let passed = 0;
let failed = 0;
const check = (name, cond, extra) => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}`, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────── Stub AIDMP ─────────
const state = { hits: 0, dropFirst: 0, mode: 'ok', requests: [] };
const server = http.createServer((req, res) => {
  state.hits++;
  state.requests.push(`${req.method} ${req.url}`);
  if (state.dropFirst > 0) {
    state.dropFirst--;
    req.socket.destroy(); // looks like a refused / reset connection
    return;
  }
  const json = (status, body) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  };
  if (state.mode === '404') return json(404, { error: { message: 'Worker not found' } });
  if (state.mode === 'unknown-worker') {
    if (req.url.endsWith('/heartbeat')) return json(404, { error: { message: 'Worker not found' } });
    if (req.url.endsWith('/workers/register')) return json(201, { data: { id: 'new-worker-id' } });
  }
  return json(200, { data: { ok: true } });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

process.env.AIDMP_API_URL = `http://127.0.0.1:${port}/api`;
process.env.AIDMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'aidmp-resilience-'));
process.env.AIDMP_HEARTBEAT_SEC = '1';
const { api, AidmpError, getWorkerId, setWorkerId } = await import('../server/api.js');
const { startHeartbeat, stopHeartbeat, heartbeatSec } = await import('../server/heartbeat.js');

console.log('API retries');
state.hits = 0;
state.dropFirst = 2;
const r1 = await api('GET', '/x', undefined, { retries: 3, retryDelayMs: 30 });
check('retries until AIDMP answers', r1?.ok === true && state.hits === 3, { hits: state.hits });

state.hits = 0;
state.dropFirst = 99;
const t0 = Date.now();
const err = await api('GET', '/x', undefined, { retries: 2, retryDelayMs: 30 }).catch((e) => e);
check('gives up after the retry limit with a clear error', err instanceof AidmpError && err.status === 0 && /Cannot reach AIDMP/.test(err.message) && state.hits === 3, { hits: state.hits, msg: err?.message });
check('waits between attempts', Date.now() - t0 >= 55, Date.now() - t0);

state.hits = 0;
state.dropFirst = 99;
const noRetry = await api('GET', '/x', undefined, { timeoutMs: 2000 }).catch((e) => e);
check('does not retry unless asked', noRetry instanceof AidmpError && state.hits === 1, { hits: state.hits });

state.hits = 0;
state.dropFirst = 0;
state.mode = '404';
const answered = await api('GET', '/x', undefined, { retries: 3, retryDelayMs: 30 }).catch((e) => e);
check('an answer from AIDMP is never retried', answered instanceof AidmpError && answered.status === 404 && state.hits === 1, { hits: state.hits, status: answered?.status });

console.log('\nHeartbeat');
check('heartbeat interval comes from AIDMP_HEARTBEAT_SEC', heartbeatSec() === 1);
state.mode = 'ok';
state.hits = 0;
state.requests = [];
setWorkerId('worker-1');
startHeartbeat({ name: 'Kiro @ test', workspacePath: '/tmp/x', kind: 'kiro-ide' });
await sleep(3300);
const beats = state.requests.filter((r) => r === 'POST /api/workers/worker-1/heartbeat').length;
check('sends a heartbeat every interval without any tool call', beats >= 2 && beats <= 4, { beats, requests: state.requests });

state.requests = [];
state.dropFirst = 2;
await sleep(2500);
check('keeps beating after AIDMP was unreachable', state.requests.filter((r) => r.endsWith('/heartbeat')).length >= 2 && getWorkerId() === 'worker-1', state.requests);

state.dropFirst = 0;
state.mode = 'unknown-worker';
state.requests = [];
await sleep(2500);
check('registers again when AIDMP no longer knows the session', getWorkerId() === 'new-worker-id' && state.requests.some((r) => r === 'POST /api/workers/register'), { id: getWorkerId(), requests: state.requests });

stopHeartbeat();
state.requests = [];
await sleep(1800);
check('stops beating when asked', state.requests.length === 0, state.requests);

server.close();
fs.rmSync(process.env.AIDMP_HOME, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
