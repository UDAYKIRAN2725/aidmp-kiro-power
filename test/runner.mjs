#!/usr/bin/env node
/**
 * Tests the AIDMP runner with a stand-in for kiro-cli (test/fake-kiro-cli.mjs) against a running AIDMP API.
 *   AIDMP_API_URL=http://localhost:4202/api node test/runner.mjs
 *
 * It does NOT prove that the real `kiro-cli` accepts the command line: that depends on the installed version.
 * It proves that the runner starts, limits, stops and reports sessions correctly.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const API = process.env.AIDMP_API_URL ?? 'http://localhost:4202/api';
const unique = `Runner ${Date.now()}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aidmp-runner-test-'));
const fakeCli = path.resolve('test/fake-kiro-cli.mjs');
const cliJs = path.resolve('server/cli.js');
let passed = 0;
let failed = 0;
const check = (name, cond, extra) => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}`, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(method, p, body) {
  const res = await fetch(API + p, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, data: json?.data };
}
async function until(fn, timeoutMs = 30_000, everyMs = 300) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(everyMs);
  }
}

const made = { projects: [], workers: [] };
const project = async (name) => {
  const r = await call('POST', '/projects', { name: `${unique} ${name}`, kind: 'EXISTING', gitRepoUrl: 'https://github.com/example/runner-test' });
  made.projects.push(r.data.id);
  return r.data;
};
const queueJob = (p) => call('POST', `/projects/${p.id}/jobs`, { type: 'ANALYZE_REPO' }).then((r) => r.data);
const job = (id) => call('GET', `/jobs/${id}`).then((r) => r.data);

/** Starts the runner as its own process, with the fake CLI and test settings. */
function startRunner(extra = {}, args = ['--yes']) {
  const home = path.join(tmp, `home-${Math.random().toString(36).slice(2, 7)}`);
  fs.mkdirSync(home, { recursive: true });
  const child = spawn(process.execPath, [cliJs, 'runner', ...args], {
    env: {
      ...process.env,
      AIDMP_HOME: home,
      AIDMP_API_URL: API,
      AIDMP_RUNNER_COMMAND: `${process.execPath} ${fakeCli}`,
      AIDMP_RUNNER_ROOT: path.join(tmp, 'workspaces'),
      AIDMP_RUNNER_CLONE: 'false',
      AIDMP_RUNNER_POLL_SEC: '1',
      AIDMP_RUNNER_DELAY_SEC: '0',
      AIDMP_RUNNER_MAX: '2',
      FAKE_WORK_MS: '2500',
      ...extra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const out = { text: '', exit: null };
  child.stdout.on('data', (d) => (out.text += d));
  child.stderr.on('data', (d) => (out.text += d));
  child.on('close', (code) => (out.exit = code));
  return { child, out };
}
const stopRunner = async (r) => { r.child.kill('SIGTERM'); await until(() => r.out.exit !== null, 5000); };

console.log(`Runner test against ${API}\n`);
if ((await call('GET', '/health')).status !== 200) { console.error('API not reachable'); process.exit(2); }

// Remove what an interrupted earlier run left behind.
for (const p of (await call('GET', '/projects?search=Runner')).data ?? []) if (/^Runner \d+ /.test(p.name)) await call('DELETE', `/projects/${p.id}`);
for (const w of (await call('GET', '/workers')).data ?? []) if (/^Runner: Runner \d+ /.test(w.name) && !w.currentJob) await call('DELETE', `/workers/${w.id}`);

// ───────── Safety confirmation ─────────
console.log('Safety');
const noYes = startRunner({}, []);
await until(() => noYes.out.exit !== null, 8000);
check('refuses to start without --yes and explains the risk', noYes.out.exit === 2 && /NO human at the keyboard/.test(noYes.out.text), noYes.out);

// ───────── Concurrency, workspaces, pinning ─────────
console.log('\nConcurrency');
const projects = await Promise.all(['A', 'B', 'C'].map(project));
const jobs = [];
for (const p of projects) jobs.push(await queueJob(p));
const r1 = startRunner();
let maxRunning = 0;
const ours = new Set(jobs.map((j) => j.id));
const done = await until(async () => {
  const all = (await call('GET', '/jobs?limit=100')).data.filter((j) => ours.has(j.id));
  maxRunning = Math.max(maxRunning, all.filter((j) => j.status === 'RUNNING').length);
  return all.every((j) => j.status === 'COMPLETED') ? all : null;
}, 45_000, 250);
check('all three queued jobs are completed by runner sessions', !!done, await Promise.all(jobs.map((j) => job(j.id).then((x) => x.status))));
check('never more than 2 sessions at the same time, and 2 did run in parallel', maxRunning === 2, { maxRunning });
const sessions = (await call('GET', '/workers')).data.filter((w) => w.name.startsWith(`Runner: ${unique}`));
made.workers.push(...sessions.map((s) => s.id));
check('sessions show up as Kiro CLI sessions pinned to their project', sessions.length === 3 && sessions.every((s) => s.kind === 'kiro-cli' && s.projectId && s.project?.name.startsWith(unique)), sessions);
const wsRoot = path.join(tmp, 'workspaces');
const folders = fs.existsSync(wsRoot) ? fs.readdirSync(wsRoot) : [];
check('each project got its own workspace folder with MCP configuration', folders.length === 3 && folders.every((f) => fs.existsSync(path.join(wsRoot, f, '.kiro', 'settings', 'mcp.json'))), folders);
check('the runner logged the sessions it started', (r1.out.text.match(/Starting a session/g) ?? []).length === 3, r1.out.text);
const sameProject = await queueJob(projects[0]);
const second = await until(async () => { const x = await job(sameProject.id); return x.status === 'COMPLETED' ? x : null; }, 20_000);
check('a later job of the same project runs in the same workspace folder', !!second && fs.readdirSync(wsRoot).length === 3, fs.readdirSync(wsRoot));
await stopRunner(r1);

// ───────── An interactive session gets the first chance ─────────
console.log('\nInteractive session first');
const pI = await project('Interactive');
const ide = (await call('POST', '/workers/register', { name: `${unique} IDE`, workspacePath: '/tmp/ide', projectId: pI.id, heartbeatSec: 5 })).data;
made.workers.push(ide.id);
const spawnLog = path.join(tmp, 'spawns.log');
const r2 = startRunner({ AIDMP_RUNNER_DELAY_SEC: '4', FAKE_LOG: spawnLog });
// The IDE session is waiting for work (long-poll), like a connected Kiro chat.
const waiting = fetch(`${API}/workers/${ide.id}/next?timeoutSec=20`, { headers: { 'X-AIDMP-Worker': ide.id } }).then((r) => r.json());
await sleep(500);
const jI = await queueJob(pI);
const taken = await waiting;
check('the connected interactive session takes the job at once', taken.data?.job?.id === jI.id, taken.data?.job);
await sleep(5500); // longer than the runner's head-start delay
check('the runner does not start a session for a job that is already taken', !fs.existsSync(spawnLog) && !/Interactive/.test(r2.out.text.split('Starting a session').slice(1).join('')), r2.out.text);
await call('POST', `/jobs/${jI.id}/complete`, { status: 'COMPLETED' });
await stopRunner(r2);

// ───────── A session that cannot start ─────────
console.log('\nSessions that fail to start');
const pF = await project('Crash');
const jF = await queueJob(pF);
const crashLog = path.join(tmp, 'crash.log');
const r3 = startRunner({ FAKE_MODE: 'crash', FAKE_LOG: crashLog });
const gaveUp = await until(async () => {
  const acts = (await call('GET', `/projects/${pF.id}/activities?limit=20`)).data;
  return acts.some((a) => a.action === 'runner.start_failed' && /gave up/.test(a.message)) ? acts : null;
}, 75_000, 500);
const attempts = fs.existsSync(crashLog) ? fs.readFileSync(crashLog, 'utf8').trim().split('\n').length : 0;
check('after repeated failures the runner reports it to the project and gives up', !!gaveUp, (await call('GET', `/projects/${pF.id}/activities?limit=5`)).data?.map((a) => a.message));
check('it tried exactly 3 times, with a pause between tries', attempts === 3, { attempts });
check('the job is still queued, so the user can cancel or retry it', (await job(jF.id)).status === 'QUEUED');
await sleep(3000);
check('it stops retrying once it gave up', (fs.readFileSync(crashLog, 'utf8').trim().split('\n').length) === 3);
await call('POST', `/jobs/${jF.id}/cancel`);
await stopRunner(r3);

const pM = await project('Missing');
const jM = await queueJob(pM);
const r4 = startRunner({ AIDMP_RUNNER_COMMAND: 'definitely-not-kiro-cli --v3' });
const hinted = await until(async () => {
  const acts = (await call('GET', `/projects/${pM.id}/activities?limit=10`)).data;
  return acts.find((a) => a.action === 'runner.start_failed' && /Kiro CLI installed/.test(a.message));
}, 20_000, 400);
check('a missing kiro-cli gives a clear message in the project activity', !!hinted, hinted?.message);
await call('POST', `/jobs/${jM.id}/cancel`);
await stopRunner(r4);

// ───────── A session that never finishes ─────────
console.log('\nTime limit');
const pH = await project('Hang');
const jH = await queueJob(pH);
const r5 = startRunner({ FAKE_MODE: 'hang', AIDMP_RUNNER_JOB_TIMEOUT_SEC: '4' });
const stopped = await until(() => /ran longer than 4s\. Stopping it/.test(r5.out.text) && /while the job was still running/.test(r5.out.text), 25_000, 400);
check('a session that runs too long is stopped, and AIDMP is left to recover the job', !!stopped, r5.out.text);
const hungJob = await job(jH.id);
check('the job is still RUNNING (AIDMP recovery will requeue it once the session is gone)', hungJob.status === 'RUNNING', hungJob.status);
await stopRunner(r5);
await call('POST', `/jobs/${jH.id}/cancel`);

// Cleanup: projects first (their jobs go with them), then every session this test created.
for (const id of made.projects) await call('DELETE', `/projects/${id}`);
for (const w of (await call('GET', '/workers')).data ?? []) if (w.name.startsWith(`Runner: ${unique}`) || w.name.startsWith(`${unique} `)) await call('DELETE', `/workers/${w.id}`);
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
