#!/usr/bin/env node
/**
 * Stand-in for `kiro-cli` used by test/runner.mjs. Reads the prompt on stdin like the real one, then behaves like an
 * agent session would, but through the REST API: it registers as a pinned session, takes ITS job, works for a moment
 * and completes it.
 *
 * FAKE_MODE: ok (default) | crash (exit before taking the job) | hang (take the job, then never finish)
 * FAKE_WORK_MS: how long the "work" takes. FAKE_LOG: file that gets one line per start (spawn counting).
 */
import fs from 'node:fs';
import path from 'node:path';

const mode = process.env.FAKE_MODE ?? 'ok';
const workMs = Number(process.env.FAKE_WORK_MS ?? 500);
const API = process.env.AIDMP_API_URL;
const projectId = process.env.AIDMP_PROJECT_ID;
const jobId = process.env.AIDMP_JOB_ID;

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, `${jobId} ${mode} ${Date.now()}\n`);

// The runner must give the session everything it needs.
const problems = [];
const mcp = path.join(process.cwd(), '.kiro', 'settings', 'mcp.json');
let server;
try {
  server = JSON.parse(fs.readFileSync(mcp, 'utf8')).mcpServers?.aidmp;
} catch {
  problems.push('no .kiro/settings/mcp.json in the workspace');
}
if (server) {
  if (!server.autoApprove?.includes('*')) problems.push('aidmp tools are not auto-approved');
  if (server.env?.AIDMP_PROJECT_ID !== projectId) problems.push('MCP server is not pinned to the project');
  if (server.env?.AIDMP_SESSION_KIND !== 'kiro-cli') problems.push('MCP server does not mark the session as kiro-cli');
  if (!fs.existsSync(server.args?.[0] ?? '')) problems.push('MCP server path does not exist');
  if (JSON.stringify(server).includes('AIDMP_TOKEN')) problems.push('the agent token must not be written into the workspace');
}
for (const needle of [jobId, projectId, 'aidmp_connect', 'aidmp_complete_job', 'Do NOT call `aidmp_next_job` again', '# Rules (steering)', '# Skill: aidmp-worker']) {
  if (!prompt.includes(needle)) problems.push(`prompt is missing: ${needle}`);
}
if (problems.length) {
  console.error('FAKE CLI PROBLEMS: ' + problems.join('; '));
  process.exit(3);
}

if (mode === 'crash') {
  console.error('fake kiro-cli: simulated crash before connecting');
  process.exit(1);
}

const call = async (method, p, body, workerId) => {
  const res = await fetch(API + p, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(workerId ? { 'X-AIDMP-Worker': workerId } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return (await res.json()).data;
};

const name = process.env.AIDMP_SESSION_NAME;
const worker = await call('POST', '/workers/register', { name, workspacePath: process.cwd(), kind: process.env.AIDMP_SESSION_KIND, projectId, heartbeatSec: 5 });
const next = await call('GET', `/workers/${worker.id}/next?timeoutSec=5&projectId=${projectId}`, undefined, worker.id);
if (!next.job || next.job.id !== jobId) {
  console.error(`fake kiro-cli: expected job ${jobId}, got ${next.job?.id}`);
  process.exit(4);
}

if (mode === 'hang') {
  console.log('fake kiro-cli: took the job and now hangs');
  setInterval(() => undefined, 1000); // never finishes; the runner has to stop it
} else {
  await new Promise((r) => setTimeout(r, workMs));
  await call('POST', `/jobs/${jobId}/complete`, { status: 'COMPLETED', summary: 'fake session finished' }, worker.id);
  console.log('fake kiro-cli: done');
}
