#!/usr/bin/env node
/**
 * End-to-end test: starts the MCP server over stdio with a real MCP client and drives a mini build flow
 * against a running AIDMP API. Simulates the human (Inbox) with direct REST calls.
 *   AIDMP_API_URL=http://localhost:4000/api [AIDMP_TOKEN=...] node test/e2e.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const API = process.env.AIDMP_API_URL ?? 'http://localhost:4000/api';
const TOKEN = process.env.AIDMP_TOKEN ?? '';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aidmp-e2e-'));
let passed = 0;
let failed = 0;
const check = (name, cond, extra) => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}`, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); }
};

async function rest(method, p, body, form) {
  const headers = {};
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + p, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  return res.status === 204 ? null : (await res.json()).data;
}

function textPdf(text) {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return new Blob([out], { type: 'application/pdf' });
}

const client = new Client({ name: 'aidmp-e2e', version: '0.0.1' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.resolve('server/index.js')],
  env: { ...process.env, AIDMP_HOME: home, AIDMP_API_URL: API, AIDMP_TOKEN: TOKEN, AIDMP_HEARTBEAT_SEC: '1' },
  stderr: 'ignore',
});
await client.connect(transport);

async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content?.[0]?.text ?? '';
  let data = text;
  try { data = JSON.parse(text); } catch { /* plain text */ }
  return { isError: !!r.isError, data, text };
}

console.log(`MCP e2e against ${API}\n`);

const { tools } = await client.listTools();
check(`lists ${tools.length} tools`, tools.length === 26 && tools.every((t) => t.name.startsWith('aidmp_') && t.inputSchema?.type === 'object'), tools.map((t) => t.name));

const status = await call('aidmp_status');
check('aidmp_status ready', status.data.status === 'ready', status.data);

// The "user" creates a project with SOW + repo in the UI.
const form = new FormData();
form.append('name', `E2E ${Date.now()}`);
form.append('gitRepoUrl', 'https://github.com/example/todo-app');
form.append('sow', textPdf('SOW: Build a todo app with user login and task lists'), 'sow.pdf');
const project = await rest('POST', '/projects', null, form);
check('user created project with SOW', !!project?.id, project);
const projectId = project.id;

const list = await call('aidmp_list_projects');
check('aidmp_list_projects finds it', Array.isArray(list.data) && list.data.some((p) => p.id === projectId && p.documents === 1), list.data);
const ctx = await call('aidmp_get_project_context', { projectId });
check('aidmp_get_project_context', ctx.data.project?.id === projectId && ctx.data.documents.length === 1, ctx.data);
const sow = await call('aidmp_read_sow', { projectId });
check('aidmp_read_sow returns text', !sow.isError && sow.data.text.includes('todo app'), sow.data);

const ids = {};
for (const [name, type] of [['E2E Planner', 'PLANNER'], ['E2E Developer', 'DEVELOPER'], ['E2E Tester', 'TESTER'], ['E2E Reviewer', 'REVIEWER']]) {
  const r = await call('aidmp_register_agent', { name, type, projectId });
  ids[type] = r.data.id;
}
check('aidmp_register_agent x4', Object.values(ids).every(Boolean), ids);
const again = await call('aidmp_register_agent', { name: 'e2e developer', type: 'DEVELOPER', projectId });
check('register is idempotent (case-insensitive)', again.data.id === ids.DEVELOPER, again.data);

await call('aidmp_update_project', { projectId, status: 'PLANNING' });
const plan = await call('aidmp_start_execution', { agentId: ids.PLANNER, summary: 'Planning from SOW' });
check('aidmp_start_execution', !!plan.data.executionId, plan.data);
const lg = await call('aidmp_log', { executionId: plan.data.executionId, lines: [{ message: 'Read SOW' }, { message: 'Drafted 3 tasks' }] });
check('aidmp_log', lg.data.appended === 2, lg.data);

const ap = await call('aidmp_request_approval', { projectId, type: 'PLAN_APPROVAL', title: 'Approve plan (3 tasks)', description: '1. Setup\n2. Auth\n3. Lists', agentId: ids.PLANNER });
check('aidmp_request_approval', !!ap.data.approvalId, ap.data);
const w1 = await call('aidmp_wait_for_approval', { approvalId: ap.data.approvalId, timeoutSec: 5 });
check('wait returns PENDING after timeout', w1.data.status === 'PENDING', w1.data);
const waiting = call('aidmp_wait_for_approval', { approvalId: ap.data.approvalId, timeoutSec: 30 });
await new Promise((r) => setTimeout(r, 500));
await rest('POST', `/approvals/${ap.data.approvalId}/respond`, { status: 'APPROVED', response: 'Looks good' }); // the human in the Inbox
const w2 = await waiting;
check('wait wakes on human approval', w2.data.status === 'APPROVED' && w2.data.response === 'Looks good', w2.data);

const created = await call('aidmp_create_tasks', {
  projectId,
  actorName: 'E2E Planner',
  tasks: [
    { key: 'setup', title: 'Project setup', priority: 'HIGH', acceptanceCriteria: '- repo builds', assigneeId: ids.DEVELOPER },
    { key: 'auth', title: 'User login', dependsOnKeys: ['setup'], assigneeId: ids.DEVELOPER },
    { key: 'lists', title: 'Task lists', dependsOnKeys: ['auth'] },
  ],
});
check('aidmp_create_tasks', Array.isArray(created.data) && created.data.length === 3 && created.data[2].dependsOn.length === 1, created.data);
await call('aidmp_finish_execution', { executionId: plan.data.executionId, status: 'COMPLETED', summary: 'Plan approved' });
await call('aidmp_update_project', { projectId, status: 'IN_PROGRESS' });

const setupTask = created.data.find((t) => t.key === 'setup');
const st = await call('aidmp_update_task', { taskId: setupTask.id, status: 'IN_PROGRESS' });
check('aidmp_update_task → IN_PROGRESS', st.data.status === 'IN_PROGRESS', st.data);
const dev = await call('aidmp_start_execution', { agentId: ids.DEVELOPER, taskId: setupTask.id });
const commit = await call('aidmp_report_git', { projectId, taskId: setupTask.id, type: 'COMMIT', title: `feat(#${setupTask.number}): scaffold`, branch: 'main', sha: 'a1b2c3d4e5f6', authorName: 'E2E Developer', additions: 200, deletions: 3 });
check('aidmp_report_git', commit.data.recorded === true, commit.data);
const tests = await call('aidmp_report_tests', { projectId, taskId: setupTask.id, suiteName: 'unit', status: 'FAILED', totalTests: 10, passedTests: 9, failedTests: 1, commitSha: 'a1b2c3d4e5f6' });
check('aidmp_report_tests', !!tests.data.id, tests.data);
const err = await call('aidmp_report_error', { projectId, taskId: setupTask.id, agentId: ids.DEVELOPER, message: 'Test x failed', severity: 'MEDIUM', source: 'test' });
check('aidmp_report_error', !!err.data.id, err.data);
const badTests = await call('aidmp_report_tests', { projectId, suiteName: 'bad', status: 'PASSED', totalTests: 1, passedTests: 5, failedTests: 0 });
check('API validation surfaces as tool error', badTests.isError && /cannot exceed/i.test(badTests.text), badTests.text);
await call('aidmp_update_task', { taskId: setupTask.id, status: 'DONE' });
const fin = await call('aidmp_finish_execution', { executionId: dev.data.executionId, status: 'COMPLETED', summary: 'Setup done' });
check('aidmp_finish_execution', fin.data.status === 'COMPLETED', fin.data);
const act = await call('aidmp_add_activity', { projectId, actorName: 'E2E Developer', action: 'milestone', message: 'Setup complete' });
check('aidmp_add_activity', act.data.recorded === true, act.data);

const missing = await call('aidmp_get_project_context', { projectId: '00000000-0000-0000-0000-000000000000' });
check('unknown project → tool error', missing.isError && /not found/i.test(missing.text), missing.text);
const badArgs = await client.callTool({ name: 'aidmp_update_task', arguments: { taskId: 'nope' } }).catch((e) => ({ isError: true, content: [{ text: e.message }] }));
check('invalid arguments rejected', badArgs.isError, badArgs);

const after = await rest('GET', `/projects/${projectId}`);
check('dashboard reflects progress (1/3 done)', after.taskBreakdown.DONE === 1 && after.status === 'IN_PROGRESS', after.taskBreakdown);

// ───────── Worker mode (jobs started from the UI) ─────────
console.log('\nWorker mode');
const early = await call('aidmp_next_job', { timeoutSec: 1 });
check('next_job before connect → tool error', early.isError && /aidmp_connect/.test(early.text), early.text);
const conn = await call('aidmp_connect', { workspacePath: '/tmp/e2e-workspace', name: 'E2E Kiro' });
check('aidmp_connect', !conn.isError && !!conn.data.workerId && conn.data.currentJob === null, conn.data);
const idle = await call('aidmp_next_job', { timeoutSec: 1 });
check('next_job with empty queue → job null', idle.data.job === null, idle.data);

// The MCP server pings AIDMP on its own, so a session that is busy thinking still counts as alive.
const seenAt = async () => new Date((await rest('GET', '/workers')).find((w) => w.id === conn.data.workerId).lastSeenAt).getTime();
const seen1 = await seenAt();
await new Promise((r) => setTimeout(r, 3500));
const seen2 = await seenAt();
check('the session keeps checking in on its own (heartbeat)', seen2 - seen1 >= 2000, { seen1, seen2 });

const workersList = await rest('GET', '/workers');
check('UI sees the worker online', workersList.some((w) => w.id === conn.data.workerId && w.online), workersList);

// The user clicks "Start build" in the UI while the agent is already waiting.
const waitingJob = call('aidmp_next_job', { timeoutSec: 30 });
await new Promise((r) => setTimeout(r, 500));
const tStart = Date.now();
const job = await rest('POST', `/projects/${projectId}/jobs`, { instructions: 'Prefer TypeScript' });
const got = await waitingJob;
check('waiting agent receives the job right away', got.data.job?.id === job.id && got.data.job.instructions === 'Prefer TypeScript' && Date.now() - tStart < 6000, got.data);
check('job carries the project', got.data.job?.project?.id === projectId, got.data);

const c1 = await call('aidmp_job_checkpoint', { jobId: job.id, timeoutSec: 1 });
check('checkpoint → continue', c1.data.action === 'continue', c1.data);
await rest('POST', `/jobs/${job.id}/pause`);
const c2 = await call('aidmp_job_checkpoint', { jobId: job.id, timeoutSec: 1 });
check('checkpoint after UI pause → paused', c2.data.action === 'paused', c2.data);
const pausedCall = call('aidmp_job_checkpoint', { jobId: job.id, timeoutSec: 30 });
await new Promise((r) => setTimeout(r, 500));
await rest('POST', `/jobs/${job.id}/resume`);
const c3 = await pausedCall;
check('paused checkpoint returns continue after UI resume', c3.data.action === 'continue', c3.data);
const mid = await rest('GET', `/jobs/${job.id}`);
check('UI shows job RUNNING with this worker', mid.status === 'RUNNING' && mid.worker?.id === conn.data.workerId, mid);

const reconnect = await call('aidmp_connect', { workspacePath: '/tmp/e2e-workspace', name: 'E2E Kiro' });
check('reconnecting (new chat) returns the unfinished job', reconnect.data.workerId === conn.data.workerId && reconnect.data.currentJob?.id === job.id, reconnect.data);
const resumedJob = await call('aidmp_next_job', { timeoutSec: 1 });
check('next_job returns the unfinished job as resumed', resumedJob.data.resumed === true && resumedJob.data.job.id === job.id, resumedJob.data);

await rest('POST', `/jobs/${job.id}/cancel`);
const c4 = await call('aidmp_job_checkpoint', { jobId: job.id, timeoutSec: 1 });
check('checkpoint after UI stop → stop', c4.data.action === 'stop', c4.data);
const comp = await call('aidmp_complete_job', { jobId: job.id, status: 'CANCELLED', summary: 'Stopped by the user after setup' });
check('aidmp_complete_job(CANCELLED)', comp.data.status === 'CANCELLED', comp.data);
const compAgain = await call('aidmp_complete_job', { jobId: job.id, status: 'COMPLETED' });
check('completing twice → tool error', compAgain.isError, compAgain.text);
const finalJob = await rest('GET', `/jobs/${job.id}`);
check('UI sees the final status and summary', finalJob.status === 'CANCELLED' && finalJob.summary === 'Stopped by the user after setup', finalJob);

// ───────── Existing codebase: analyse, feature, editable plan ─────────
console.log('\nExisting codebase');
const exForm = await rest('POST', '/projects', { name: `E2E Existing ${Date.now()}`, kind: 'EXISTING', gitRepoUrl: 'https://github.com/example/legacy' });
check('user created an existing-codebase project', exForm?.kind === 'EXISTING', exForm);
const exId = exForm.id;

const an = await rest('POST', `/projects/${exId}/jobs`, { type: 'ANALYZE_REPO', instructions: 'Focus on the API layer' });
const anJob = await call('aidmp_next_job', { timeoutSec: 5 });
check('agent receives the analysis job', anJob.data.job?.id === an.id && anJob.data.job.type === 'ANALYZE_REPO' && /aidmp-analyze/.test(anJob.data.next), anJob.data);
const saved = await call('aidmp_save_profile', { projectId: exId, summary: 'Express API with a React front end', techStack: 'TypeScript, Express, React', testCommand: 'npm test', defaultBranch: 'main', jobId: an.id });
check('aidmp_save_profile', saved.data.saved === true, saved.data);
await call('aidmp_complete_job', { jobId: an.id, status: 'COMPLETED', summary: 'Profile saved' });
const exDetail = await rest('GET', `/projects/${exId}`);
check('UI sees the profile', exDetail.profile?.testCommand === 'npm test' && exDetail.profile.analyzedByJobId === an.id, exDetail.profile);

const ft = await rest('POST', `/projects/${exId}/jobs`, { type: 'FEATURE', title: 'Export to CSV', instructions: 'Users can download their data as CSV' });
const ftJob = await call('aidmp_next_job', { timeoutSec: 5 });
check('agent receives the feature job with a branch', ftJob.data.job?.type === 'FEATURE' && ftJob.data.job.branchName === ft.branchName && /aidmp-feature/.test(ftJob.data.next) && ftJob.data.job.title === 'Export to CSV', ftJob.data);
const fctx = await call('aidmp_get_project_context', { projectId: exId });
check('context gives the agent the profile', fctx.data.profile?.techStack === 'TypeScript, Express, React' && fctx.data.project.kind === 'EXISTING', fctx.data.profile);

const badPlanTool = await call('aidmp_request_approval', { projectId: exId, type: 'DECISION', title: 'x', plan: [{ key: 'a', title: 'A' }] });
check('plan on a non-plan approval → tool error', badPlanTool.isError, badPlanTool.text);
const planReq = await call('aidmp_request_approval', {
  projectId: exId,
  type: 'PLAN_APPROVAL',
  title: 'Plan: Export to CSV',
  description: '**Impact**: reports module',
  plan: [
    { key: 'endpoint', title: 'Add /export endpoint', priority: 'HIGH', acceptanceCriteria: '- returns CSV' },
    { key: 'button', title: 'Add export button', dependsOnKeys: ['endpoint'] },
    { key: 'docs', title: 'Update docs' },
  ],
});
check('plan approval raised with structured tasks', !!planReq.data.approvalId, planReq.data);
const planWait = call('aidmp_wait_for_approval', { approvalId: planReq.data.approvalId, timeoutSec: 30 });
await new Promise((r) => setTimeout(r, 500));
// The user edits the plan in the Inbox: drops "docs" and renames the endpoint task.
await rest('POST', `/approvals/${planReq.data.approvalId}/respond`, {
  status: 'APPROVED',
  payload: { tasks: [{ key: 'endpoint', title: 'Add GET /export.csv endpoint', priority: 'HIGH' }, { key: 'button', title: 'Add export button', dependsOnKeys: ['endpoint'] }] },
});
const planDone = await planWait;
check('wait returns the tasks AIDMP created from the edited plan', planDone.data.status === 'APPROVED' && planDone.data.tasksCreated?.length === 2 && /Do not create them again/.test(planDone.data.next), planDone.data);
const exTasks = await rest('GET', `/tasks?projectId=${exId}`);
check('the edited plan became the real tasks', exTasks.length === 2 && exTasks.some((t) => t.title === 'Add GET /export.csv endpoint') && !exTasks.some((t) => t.title === 'Update docs'), exTasks.map((t) => t.title));

const donePr = await call('aidmp_complete_job', { jobId: ft.id, status: 'COMPLETED', summary: 'Added CSV export', prUrl: 'https://github.com/example/legacy/pull/12' });
check('aidmp_complete_job with prUrl', donePr.data.status === 'COMPLETED', donePr.data);
const ftFinal = await rest('GET', `/jobs/${ft.id}`);
check('UI sees the pull request link', ftFinal.prUrl === 'https://github.com/example/legacy/pull/12', ftFinal);
await rest('DELETE', `/projects/${exId}`);

// ───────── Steering from the UI: settings, notes, skip and retry ─────────
console.log('\nSteering from the UI');
const sp = await rest('POST', '/projects', { name: `E2E Steering ${Date.now()}`, kind: 'EXISTING', gitRepoUrl: 'https://github.com/example/steer' });
await rest('PUT', `/projects/${sp.id}/settings`, { autonomy: 'HANDS_OFF', maxFixAttempts: 4, guidelines: 'Use pnpm' });
const sj = await rest('POST', `/projects/${sp.id}/jobs`, { type: 'BUGFIX', title: 'Fix crash', instructions: 'App crashes on empty input' });
const sNext = await call('aidmp_next_job', { timeoutSec: 5 });
check('next_job carries the settings the user chose', sNext.data.settings?.autonomy === 'HANDS_OFF' && sNext.data.settings.maxFixAttempts === 4 && sNext.data.settings.guidelines === 'Use pnpm' && sNext.data.job.branchName.startsWith('fix/'), sNext.data);
const stA = await rest('POST', '/tasks', { projectId: sp.id, title: 'Reproduce with a test', status: 'TODO' });
const stB = await rest('POST', '/tasks', { projectId: sp.id, title: 'Fix the crash', status: 'FAILED' });

await rest('POST', `/projects/${sp.id}/notes`, { body: 'Please keep the fix small' });
await rest('POST', `/projects/${sp.id}/notes`, { body: 'Retry this, the config is fixed now', taskId: stB.id });
const steer = await call('aidmp_job_checkpoint', { jobId: sj.id, timeoutSec: 1 });
check('checkpoint hands the agent the user notes', steer.data.action === 'continue' && steer.data.newNotes?.length === 2 && steer.data.newNotes[1].taskNumber === stB.number, steer.data);
const steer2 = await call('aidmp_job_checkpoint', { jobId: sj.id, timeoutSec: 1 });
check('notes arrive only once', steer2.data.newNotes?.length === 0, steer2.data);
const ack = await call('aidmp_add_note', { projectId: sp.id, body: 'Understood, keeping it small', taskId: stB.id, actorName: 'E2E Kiro' });
check('aidmp_add_note', ack.data.recorded === true, ack.data);
const thread = await call('aidmp_get_notes', { projectId: sp.id, taskId: stB.id });
check('aidmp_get_notes returns the task thread, oldest first', thread.data.length === 2 && thread.data[0].from === 'user' && thread.data[1].from === 'agent', thread.data);
const uiNotes = await rest('GET', `/projects/${sp.id}/notes`);
check('UI sees which notes the agent received', uiNotes.filter((n) => n.authorType === 'USER').every((n) => n.deliveredAt), uiNotes);

// The user retries the failed task from the UI; the agent skips a task through the tool.
await rest('PATCH', `/tasks/${stB.id}`, { status: 'TODO' });
const skipped = await call('aidmp_update_task', { taskId: stA.id, status: 'SKIPPED' });
check('aidmp_update_task accepts SKIPPED', skipped.data.status === 'SKIPPED', skipped.data);
const spDetail = await rest('GET', `/projects/${sp.id}`);
check('skipped tasks leave the progress count', spDetail.taskCount === 1 && spDetail.taskBreakdown.SKIPPED === 1, spDetail.taskBreakdown);

// Settings changed in the UI reach a running agent at its next checkpoint.
await rest('PUT', `/projects/${sp.id}/settings`, { autonomy: 'CAUTIOUS' });
const steer3 = await call('aidmp_job_checkpoint', { jobId: sj.id, timeoutSec: 1 });
check('changed settings reach the running agent', steer3.data.settings?.autonomy === 'CAUTIOUS' && steer3.data.settings.guidelines === 'Use pnpm', steer3.data.settings);
await call('aidmp_complete_job', { jobId: sj.id, status: 'COMPLETED', summary: 'Fixed' });
await rest('DELETE', `/projects/${sp.id}`);

// ───────── Parallel sessions: pinning and queue order ─────────
console.log('\nParallel sessions');
const pinA = await rest('POST', '/projects', { name: `E2E PinA ${Date.now()}`, kind: 'EXISTING', gitRepoUrl: 'https://github.com/example/pin-a' });
const pinB = await rest('POST', '/projects', { name: `E2E PinB ${Date.now()}`, kind: 'EXISTING', gitRepoUrl: 'https://github.com/example/pin-b' });
const jobOnA = await rest('POST', `/projects/${pinA.id}/jobs`, { type: 'ANALYZE_REPO' });
const jobOnB = await rest('POST', `/projects/${pinB.id}/jobs`, { type: 'ANALYZE_REPO' });
const pinned = await call('aidmp_connect', { workspacePath: '/tmp/e2e-pinned', name: 'E2E Pinned', projectId: pinB.id });
check('aidmp_connect can pin the session to a project', pinned.data.pinnedTo === pinB.name, pinned.data);
const pinnedJob = await call('aidmp_next_job', { timeoutSec: 5 });
check('a pinned session takes only its own project’s job, even though the other is older', pinnedJob.data.job?.id === jobOnB.id, pinnedJob.data);
await call('aidmp_complete_job', { jobId: jobOnB.id, status: 'COMPLETED' });
const stillQueued = await rest('GET', `/jobs/${jobOnA.id}`);
check('the other project’s job is still waiting for a session that can take it', stillQueued.status === 'QUEUED', stillQueued.status);
await rest('POST', `/jobs/${jobOnA.id}/priority`, { priority: 'HIGH' });
const queue = await rest('GET', '/queue');
check('the queue API shows it first with its priority', queue[0]?.job.id === jobOnA.id && queue[0].job.priority === 'HIGH', queue.slice(0, 2).map((i) => [i.position, i.job.priority]));
await rest('POST', `/jobs/${jobOnA.id}/cancel`);
await rest('DELETE', `/projects/${pinA.id}`);
await rest('DELETE', `/projects/${pinB.id}`);

// cleanup
for (const w of await rest('GET', '/workers')) if (w.name === 'E2E Pinned') await rest('DELETE', `/workers/${w.id}`);
await rest('DELETE', `/workers/${conn.data.workerId}`).catch(() => undefined);
await rest('DELETE', `/projects/${projectId}`);
for (const id of Object.values(ids)) await rest('DELETE', `/agents/${id}`);
await client.close();
fs.rmSync(home, { recursive: true, force: true });

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
