#!/usr/bin/env node
/**
 * AIDMP MCP server (stdio). Lets a coding agent (Kiro) run AIDMP locally in Docker,
 * read the SOW, publish its plan and progress, and stop at human checkpoints answered in the AIDMP Inbox.
 * All output goes to stdout as MCP messages; diagnostics go to stderr only.
 */
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import { api, getWorkerId, setWorkerId } from './api.js';
import { heartbeatSec, startHeartbeat } from './heartbeat.js';
import { getStatus, startSetup, stopStack } from './setup.js';
import os from 'node:os';

const server = new McpServer({ name: 'aidmp', version: '0.1.0' });

const ok = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] });
const fail = (err) => ({ isError: true, content: [{ type: 'text', text: `Error: ${err?.message ?? String(err)}` }] });

/** Registers a tool whose handler errors are returned to the agent as tool errors (not protocol errors). */
function tool(name, description, shape, handler) {
  server.registerTool(name, { description, inputSchema: z.object(shape) }, async (args) => {
    try {
      return ok(await handler(args ?? {}));
    } catch (err) {
      return fail(err);
    }
  });
}

const uuid = () => z.string().uuid();
const TASK_STATUS = z.enum(['BACKLOG', 'TODO', 'IN_PROGRESS', 'IN_REVIEW', 'TESTING', 'DONE', 'FAILED', 'SKIPPED']);
const PRIORITY = z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
const PROJECT_STATUS = z.enum(['PLANNING', 'READY', 'IN_PROGRESS', 'TESTING', 'COMPLETED', 'FAILED', 'ON_HOLD']);

// ───────── Environment ─────────

tool(
  'aidmp_setup',
  'Install and start AIDMP locally in Docker (clones the AIDMP repo on first run). Returns immediately with status "starting"; then poll aidmp_status until "ready". Safe to call when already running.',
  {
    apiPort: z.number().int().min(1024).max(65535).optional().describe('Host port for the AIDMP API (default 4000)'),
    webPort: z.number().int().min(1024).max(65535).optional().describe('Host port for the AIDMP UI (default 8080)'),
    seedDemoData: z.boolean().optional().describe('Load demo data on first start (default false)'),
    update: z.boolean().optional().describe('Pull the latest AIDMP version and rebuild'),
  },
  (a) => startSetup(a),
);

tool('aidmp_status', 'Check whether AIDMP is running and reachable. Returns ready | starting | failed | not_running, the UI URL, and recent setup logs.', {}, () => getStatus());

tool('aidmp_stop', 'Stop the AIDMP Docker stack. Data is kept.', {}, () => stopStack());

// ───────── Worker mode: take jobs started from the AIDMP UI ─────────

const requireWorker = () => {
  const id = getWorkerId();
  if (!id) throw new Error('Not connected to AIDMP yet. Call aidmp_connect first.');
  return id;
};

tool(
  'aidmp_connect',
  'Register this Kiro session as an AIDMP worker so builds started in the AIDMP UI are sent here. Call once per chat, then loop on aidmp_next_job. If this session had an unfinished job, it is returned in currentJob.',
  {
    workspacePath: z.string().min(1).max(500).describe('Absolute path of the folder open in Kiro (where the code will live)'),
    name: z.string().min(1).max(80).optional().describe('Display name in the AIDMP UI (default: Kiro @ <computer name>)'),
    projectId: uuid().optional().describe('Pin this session to one project: it then only takes that project\'s jobs. Use it when the user said this folder belongs to one project.'),
  },
  async ({ workspacePath, name, projectId }) => {
    // The AIDMP runner starts sessions with these set, so they are named, typed and pinned without relying on the model.
    const registration = {
      name: name ?? process.env.AIDMP_SESSION_NAME ?? `Kiro @ ${os.hostname()}`,
      workspacePath,
      kind: process.env.AIDMP_SESSION_KIND ?? 'kiro-ide',
      ...((projectId ?? process.env.AIDMP_PROJECT_ID) ? { projectId: projectId ?? process.env.AIDMP_PROJECT_ID } : {}),
    };
    const worker = await api('POST', '/workers/register', { ...registration, heartbeatSec: heartbeatSec() });
    setWorkerId(worker.id);
    // From now on AIDMP hears from this session every few seconds, even while the model is busy.
    startHeartbeat(registration);
    return {
      workerId: worker.id,
      name: worker.name,
      workspacePath: worker.workspacePath,
      pinnedTo: worker.project?.name ?? null,
      currentJob: worker.currentJob,
      next: worker.currentJob ? 'You have an unfinished job: call aidmp_next_job to get it back.' : 'Connected. Call aidmp_next_job to wait for work started in the AIDMP UI.',
    };
  },
);

tool(
  'aidmp_next_job',
  'Wait (up to timeoutSec, default 50) for the next job started in the AIDMP UI. Returns {job: null} when nothing arrived: call it again immediately. Returns the job when work is available, or your unfinished job again (resumed: true). Job types: BUILD_PROJECT (build from the SOW), ANALYZE_REPO (read an existing repo and save a profile), FEATURE and BUGFIX (work on a branch of an existing repo; the job has title, instructions and branchName).',
  {
    timeoutSec: z.number().int().min(1).max(55).optional(),
    projectId: uuid().optional().describe('Only take jobs for this project. Use it when the user said this Kiro folder belongs to one project.'),
  },
  async ({ timeoutSec = 50, projectId }) => {
    const id = requireWorker();
    const qs = `timeoutSec=${timeoutSec}${projectId ? `&projectId=${projectId}` : ''}`;
    // Retries cover AIDMP restarting: a long-poll is safe to repeat, and the model never sees the blip.
    const r = await api('GET', `/workers/${id}/next?${qs}`, undefined, { timeoutMs: (timeoutSec + 15) * 1000, retries: 6 });
    if (!r.job) return { job: null, message: 'No job yet. Call aidmp_next_job again.' };
    const skill = { BUILD_PROJECT: 'aidmp-build', ANALYZE_REPO: 'aidmp-analyze', FEATURE: 'aidmp-feature', BUGFIX: 'aidmp-feature' }[r.job.type];
    return { ...r, next: `Do this job by following the ${skill} skill (job type ${r.job.type}). Call aidmp_job_checkpoint between tasks and aidmp_complete_job at the end.` };
  },
);

tool(
  'aidmp_job_checkpoint',
  'Check whether to keep working on a job. Call between tasks and before raising approvals. continue = proceed; the result also carries the current project `settings` and `newNotes` (messages the user wrote in the UI since the last checkpoint: treat them as instructions and acknowledge them with aidmp_add_note). paused = the user paused the job: do nothing and call again. stop = the user stopped it: wrap up and call aidmp_complete_job with status CANCELLED.',
  { jobId: uuid(), timeoutSec: z.number().int().min(1).max(55).optional() },
  async ({ jobId, timeoutSec = 30 }) => {
    requireWorker();
    return api('GET', `/jobs/${jobId}/checkpoint?timeoutSec=${timeoutSec}`, undefined, { timeoutMs: (timeoutSec + 15) * 1000, retries: 6 });
  },
);

tool(
  'aidmp_add_note',
  'Write a short note the user sees in the AIDMP UI, on a task or on the whole project. Use it to acknowledge a note from the user ("Will use the existing logger"), to record a decision you made on your own, or to say what you changed after a retry.',
  {
    projectId: uuid(),
    body: z.string().min(1).max(4000),
    taskId: uuid().optional().describe('Set when the note concerns one task'),
    actorName: z.string().max(80).optional().describe('Defaults to the agent session name'),
  },
  async ({ projectId, ...rest }) => {
    const n = await api('POST', `/projects/${projectId}/notes/agent`, rest);
    return { noteId: n.id, recorded: true };
  },
);

tool(
  'aidmp_get_notes',
  'Read the notes between the user and the agent for a project, or for one task. Call it before you start a task the user retried or edited, to see what they asked for. Oldest first.',
  { projectId: uuid(), taskId: uuid().optional(), limit: z.number().int().min(1).max(100).optional() },
  async ({ projectId, taskId, limit }) => {
    const qs = new URLSearchParams();
    if (taskId) qs.set('taskId', taskId);
    if (limit) qs.set('limit', String(limit));
    const notes = await api('GET', `/projects/${projectId}/notes${qs.size ? `?${qs}` : ''}`);
    return notes.map((n) => ({ from: n.authorType === 'USER' ? 'user' : 'agent', author: n.authorName, task: n.task ? `#${n.task.number} ${n.task.title}` : null, body: n.body, at: n.createdAt }));
  },
);

tool(
  'aidmp_complete_job',
  'Finish a job: COMPLETED when the work is done, FAILED when it could not be finished, CANCELLED after the user stopped it. Include a short summary (what was built, what is left). Then call aidmp_next_job again.',
  {
    jobId: uuid(),
    status: z.enum(['COMPLETED', 'FAILED', 'CANCELLED']),
    summary: z.string().max(4000).optional(),
    prUrl: z.string().url().max(500).optional().describe('FEATURE and BUGFIX jobs: link to the pull request you opened, if you opened one'),
  },
  async ({ jobId, ...rest }) => {
    requireWorker();
    const j = await api('POST', `/jobs/${jobId}/complete`, rest);
    return { jobId: j.id, status: j.status, next: 'Call aidmp_next_job to wait for the next job.' };
  },
);

// ───────── Projects & SOW ─────────

tool('aidmp_list_projects', 'List projects in AIDMP (id, name, status, progress, repo URL, document count).', { status: PROJECT_STATUS.optional() }, async ({ status }) => {
  const projects = await api('GET', `/projects${status ? `?status=${status}` : ''}`);
  return projects.map((p) => ({ id: p.id, name: p.name, status: p.status, progress: p.progress, gitRepoUrl: p.gitRepoUrl, documents: p.documentCount, tasks: p.taskCount }));
});

tool(
  'aidmp_get_project_context',
  'Snapshot of a project: metadata, SOW documents, all tasks with dependencies and status, and pending approval requests. Call this to plan or to resume work.',
  { projectId: uuid() },
  ({ projectId }) => api('GET', `/projects/${projectId}/context`),
);

tool(
  'aidmp_read_sow',
  'Return the plain text of a project SOW document (PDF/DOCX). If documentId is omitted, the most recent document of the project is used.',
  { projectId: uuid(), documentId: uuid().optional() },
  async ({ projectId, documentId }) => {
    let id = documentId;
    if (!id) {
      const docs = await api('GET', `/projects/${projectId}/documents`);
      if (!docs.length) throw new Error('This project has no SOW document. Ask the user to upload one on the project page in the AIDMP UI.');
      id = docs[0].id;
    }
    return api('GET', `/documents/${id}/text`);
  },
);

tool(
  'aidmp_save_profile',
  'Save what you learned about an existing codebase (project profile). Call at the end of an ANALYZE_REPO job, or when a FEATURE/BUGFIX job finds no profile and had to analyse the repository itself. Replaces the previous profile. The user can edit it in the AIDMP UI, and later features and bug fixes read it.',
  {
    projectId: uuid(),
    summary: z.string().min(1).max(8000).describe('What the project is and does, in a few sentences'),
    techStack: z.string().max(4000).optional().describe('Languages, frameworks, database, key libraries'),
    structure: z.string().max(8000).optional().describe('Where the main modules live and how they relate'),
    conventions: z.string().max(8000).optional().describe('Code style, naming, how tests are written, branch and commit rules'),
    buildCommand: z.string().max(500).optional(),
    testCommand: z.string().max(500).optional(),
    runCommand: z.string().max(500).optional(),
    defaultBranch: z.string().max(200).optional(),
    jobId: uuid().optional().describe('The analysis job this profile comes from'),
  },
  async ({ projectId, ...body }) => {
    const p = await api('POST', `/projects/${projectId}/profile`, body);
    return { saved: true, updatedAt: p.updatedAt };
  },
);

tool('aidmp_update_project', 'Update project status (e.g. PLANNING, IN_PROGRESS, TESTING, COMPLETED, FAILED).', { projectId: uuid(), status: PROJECT_STATUS }, ({ projectId, status }) =>
  api('PATCH', `/projects/${projectId}`, { status }).then((p) => ({ id: p.id, status: p.status, progress: p.progress })),
);

// ───────── Agents ─────────

tool(
  'aidmp_register_agent',
  'Find or create an agent record by name and attach it to the project. Use one per role, e.g. "Kiro Planner" (PLANNER), "Kiro Developer" (DEVELOPER), "Kiro Tester" (TESTER), "Kiro Reviewer" (REVIEWER).',
  { name: z.string().min(1).max(80), type: z.enum(['DEVELOPER', 'TESTER', 'REVIEWER', 'PLANNER']), projectId: uuid() },
  async ({ name, type, projectId }) => {
    const agents = await api('GET', '/agents');
    const existing = agents.find((a) => a.name.toLowerCase() === name.toLowerCase());
    const agent = existing
      ? await api('PATCH', `/agents/${existing.id}`, { projectId, type })
      : await api('POST', '/agents', { name, type, projectId, runtime: 'kiro', description: `Kiro ${type.toLowerCase()} agent` });
    return { id: agent.id, name: agent.name, type: agent.type, status: agent.status };
  },
);

// ───────── Human-in-the-loop ─────────

tool(
  'aidmp_request_approval',
  'Raise a checkpoint for the human in the AIDMP Inbox and get its id. Types: PLAN_APPROVAL (task plan: pass the tasks in `plan`), DECISION (pick an option; give options), QUESTION (free-text answer), ACCESS_REQUEST (user must add credentials to .env; never ask for secret values), PUSH_APPROVAL (before git push/merge). Then call aidmp_wait_for_approval until it is no longer PENDING.',
  {
    projectId: uuid(),
    type: z.enum(['PLAN_APPROVAL', 'DECISION', 'QUESTION', 'ACCESS_REQUEST', 'PUSH_APPROVAL']),
    title: z.string().min(1).max(200),
    description: z.string().max(20000).optional().describe('Markdown/plain text the user reads to decide'),
    options: z.array(z.string().min(1).max(200)).max(10).optional().describe('Choices for DECISION'),
    plan: z
      .array(
        z.object({
          key: z.string().min(1).max(50).describe('Short unique key, e.g. "auth-api"'),
          title: z.string().min(1).max(200),
          description: z.string().max(10000).optional(),
          acceptanceCriteria: z.string().max(10000).optional(),
          priority: PRIORITY.optional(),
          dependsOnKeys: z.array(z.string()).optional().describe('Keys of tasks that must finish first'),
        }),
      )
      .min(1)
      .max(200)
      .optional()
      .describe('PLAN_APPROVAL only. The user can edit this plan in the Inbox. When they approve, AIDMP creates exactly these (edited) tasks itself, so do NOT call aidmp_create_tasks afterwards.'),
    taskId: uuid().optional(),
    agentId: uuid().optional(),
  },
  async ({ plan, ...a }) => {
    if (plan && a.type !== 'PLAN_APPROVAL') throw new Error('`plan` can only be used with type PLAN_APPROVAL.');
    const r = await api('POST', '/approvals', plan ? { ...a, payload: { tasks: plan } } : a);
    return { approvalId: r.id, status: r.status, next: 'Tell the user it is waiting in the AIDMP Inbox, then call aidmp_wait_for_approval with this approvalId.' };
  },
);

tool(
  'aidmp_wait_for_approval',
  'Wait (up to timeoutSec, default 50) for the human to respond to an approval request. Returns the status (PENDING = still waiting: call again), plus choice/response. Keep calling while PENDING; do not continue the gated work until it is APPROVED or ANSWERED.',
  { approvalId: uuid(), timeoutSec: z.number().int().min(5).max(55).optional() },
  async ({ approvalId, timeoutSec = 50 }) => {
    const r = await api('GET', `/approvals/${approvalId}/wait?timeoutSec=${timeoutSec}`, undefined, { timeoutMs: (timeoutSec + 15) * 1000, retries: 6 });
    const out = { approvalId: r.id, status: r.status, choice: r.choice, response: r.response, respondedBy: r.respondedBy };
    // For an approved plan, AIDMP has already created the (possibly edited) tasks.
    const created = r.payload?.createdTasks;
    if (created?.length) {
      return { ...out, tasksCreated: created, next: 'The approved tasks already exist in AIDMP. Do not create them again. Work on them in order, starting with tasks that have no dependencies.' };
    }
    return out;
  },
);

// ───────── Tasks ─────────

tool(
  'aidmp_create_tasks',
  'Create the approved task plan in one call. Each task has a unique key; dependsOnKeys references other keys in the same call. Returns created tasks with ids and numbers (and their key).',
  {
    projectId: uuid(),
    actorName: z.string().max(80).optional(),
    tasks: z
      .array(
        z.object({
          key: z.string().min(1).max(50),
          title: z.string().min(1).max(200),
          description: z.string().max(10000).optional(),
          acceptanceCriteria: z.string().max(10000).optional(),
          priority: PRIORITY.optional(),
          status: TASK_STATUS.optional(),
          assigneeId: uuid().optional(),
          dueDate: z.string().optional().describe('ISO date'),
          dependsOnKeys: z.array(z.string()).optional(),
          dependsOnIds: z.array(uuid()).optional(),
        }),
      )
      .min(1)
      .max(200),
  },
  async (a) => {
    const created = await api('POST', '/tasks/bulk', a);
    return created.map((t) => ({ key: t.key, id: t.id, number: t.number, title: t.title, status: t.status, dependsOn: t.dependencies.map((d) => d.number) }));
  },
);

tool(
  'aidmp_update_task',
  'Update a task: status (BACKLOG, TODO, IN_PROGRESS, IN_REVIEW, TESTING, DONE, FAILED), priority, assignee, description or acceptance criteria. Update status at every transition so the dashboard stays accurate.',
  {
    taskId: uuid(),
    status: TASK_STATUS.optional(),
    priority: PRIORITY.optional(),
    assigneeId: uuid().nullable().optional(),
    title: z.string().min(1).max(200).optional(),
    description: z.string().max(10000).optional(),
    acceptanceCriteria: z.string().max(10000).optional(),
  },
  async ({ taskId, ...rest }) => {
    const t = await api('PATCH', `/tasks/${taskId}`, rest);
    return { id: t.id, number: t.number, title: t.title, status: t.status };
  },
);

// ───────── Executions & logs ─────────

tool(
  'aidmp_start_execution',
  'Start an execution record for an agent (optionally on a task). The agent shows as WORKING on the dashboard. Returns executionId for logs.',
  { agentId: uuid(), taskId: uuid().optional(), summary: z.string().max(500).optional() },
  async ({ agentId, ...rest }) => {
    const e = await api('POST', `/agents/${agentId}/executions`, rest);
    return { executionId: e.id, status: e.status, startedAt: e.startedAt };
  },
);

tool(
  'aidmp_log',
  'Append progress lines to an execution log (visible live on the agent page). Log meaningful milestones, never secrets.',
  { executionId: uuid(), lines: z.array(z.object({ level: z.enum(['info', 'warn', 'error']).optional(), message: z.string().min(1).max(4000) })).min(1).max(200) },
  ({ executionId, lines }) => api('POST', `/executions/${executionId}/logs`, { lines }),
);

tool(
  'aidmp_finish_execution',
  'Finish an execution as COMPLETED or FAILED with a short summary.',
  { executionId: uuid(), status: z.enum(['COMPLETED', 'FAILED']), summary: z.string().max(2000).optional() },
  async ({ executionId, ...rest }) => {
    const e = await api('POST', `/executions/${executionId}/finish`, rest);
    return { executionId: e.id, status: e.status, durationMs: e.durationMs };
  },
);

// ───────── Git, tests, errors ─────────

tool(
  'aidmp_report_git',
  'Record a git event: COMMIT (needs sha), PULL_REQUEST (needs prNumber), or MERGE. Report each commit you make.',
  {
    projectId: uuid(),
    type: z.enum(['COMMIT', 'PULL_REQUEST', 'MERGE']),
    title: z.string().min(1).max(300).describe('Commit message or PR title'),
    branch: z.string().min(1).max(200),
    authorName: z.string().min(1).max(100),
    sha: z.string().max(64).optional(),
    taskId: uuid().optional(),
    baseBranch: z.string().max(200).optional(),
    prNumber: z.number().int().positive().optional(),
    prStatus: z.enum(['DRAFT', 'OPEN', 'MERGED', 'CLOSED']).optional(),
    mergeStatus: z.enum(['PENDING', 'CLEAN', 'CONFLICTS', 'MERGED']).optional(),
    additions: z.number().int().min(0).optional(),
    deletions: z.number().int().min(0).optional(),
  },
  async (a) => {
    const r = await api('POST', '/git/activities', a);
    return { id: r.id, type: r.type, recorded: true };
  },
);

tool(
  'aidmp_report_tests',
  'Record a test run result. passedTests + failedTests must not exceed totalTests.',
  {
    projectId: uuid(),
    suiteName: z.string().min(1).max(150),
    status: z.enum(['PASSED', 'FAILED', 'SKIPPED', 'RUNNING']),
    totalTests: z.number().int().min(0),
    passedTests: z.number().int().min(0),
    failedTests: z.number().int().min(0),
    durationMs: z.number().int().min(0).optional(),
    taskId: uuid().optional(),
    commitSha: z.string().max(64).optional(),
  },
  async (a) => {
    const r = await api('POST', '/tests/executions', a);
    return { id: r.id, status: r.status };
  },
);

tool(
  'aidmp_report_error',
  'Record an error (build failure, failing test, runtime error) with severity. Link the task, agent and commit when known.',
  {
    projectId: uuid(),
    message: z.string().min(1).max(2000),
    severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
    source: z.string().max(50).optional().describe('e.g. build, test, runtime, agent'),
    stackTrace: z.string().max(20000).optional(),
    taskId: uuid().optional(),
    agentId: uuid().optional(),
    commitSha: z.string().max(64).optional(),
  },
  async (a) => {
    const r = await api('POST', '/errors', a);
    return { id: r.id, severity: r.severity };
  },
);

tool(
  'aidmp_add_activity',
  'Add a short entry to the project activity feed (for milestones not covered by other tools).',
  { projectId: uuid(), actorName: z.string().min(1).max(100), action: z.string().min(1).max(80), message: z.string().min(1).max(2000) },
  ({ projectId, ...rest }) => api('POST', `/projects/${projectId}/activities`, { actorType: 'AGENT', ...rest }).then(() => ({ recorded: true })),
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error('[aidmp-mcp] ready');
