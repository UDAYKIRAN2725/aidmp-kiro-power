import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { api } from '../server/api.js';
import { AIDMP_HOME, loadConfig } from '../server/config.js';
import { buildPrompt } from './prompt.js';

const exec = promisify(execFile);
const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const WARNING = `The AIDMP runner starts Kiro CLI sessions with NO human at the keyboard, and the default command trusts all tools.
Those sessions can run commands and change files on this computer without asking. They work in their own folders under
${path.join(AIDMP_HOME, 'runner', 'workspaces')}, and AIDMP still asks you before anything is pushed, but nothing technical stops a session
from touching other places. Only run the runner on a machine and an account you are comfortable with that.

To confirm, start it again with --yes (or set AIDMP_RUNNER_YES=true).`;

const num = (name, fallback, min) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= min ? Math.floor(v) : fallback;
};

export function readOptions() {
  return {
    max: num('AIDMP_RUNNER_MAX', 2, 1), // sessions at the same time
    pollSec: num('AIDMP_RUNNER_POLL_SEC', 5, 1),
    // Give a connected interactive Kiro session this long to take a job before the runner starts one of its own.
    delaySec: num('AIDMP_RUNNER_DELAY_SEC', 20, 0),
    // A session that runs longer than this is stopped. AIDMP then recovers its job.
    timeoutSec: num('AIDMP_RUNNER_JOB_TIMEOUT_SEC', 4 * 3600, 3),
    maxStartFailures: 3,
    clone: process.env.AIDMP_RUNNER_CLONE !== 'false',
    root: process.env.AIDMP_RUNNER_ROOT || path.join(AIDMP_HOME, 'runner', 'workspaces'),
    // Whitespace-separated. The prompt is sent on stdin.
    command: (process.env.AIDMP_RUNNER_COMMAND || 'kiro-cli chat --v3 --no-interactive --trust-all-tools --require-mcp-startup').trim().split(/\s+/),
  };
}

const stamp = () => new Date().toISOString().slice(11, 19);
const log = (msg) => console.log(`[${stamp()}] ${msg}`);

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'project';

async function git(args, cwd, timeout = 120_000) {
  return exec('git', args, { cwd, timeout, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
}

/** Folder for a project: cloned once, then reused so the agent continues on the same checkout. */
async function prepareWorkspace(job, opts) {
  const dir = path.join(opts.root, `${slug(job.project.name)}-${job.project.id.slice(0, 8)}`);
  fs.mkdirSync(dir, { recursive: true });

  const isRepo = fs.existsSync(path.join(dir, '.git'));
  const empty = fs.readdirSync(dir).length === 0;
  if (opts.clone && !isRepo && empty && job.project.gitRepoUrl) {
    try {
      log(`Cloning ${job.project.gitRepoUrl} into ${dir}`);
      await git(['clone', '--quiet', job.project.gitRepoUrl, '.'], dir, 300_000);
    } catch (err) {
      log(`Could not clone the repository (${String(err.stderr || err.message).trim().split('\n').pop()}). The session will ask for help.`);
    }
  }

  // MCP configuration for this folder. It holds no secret: the MCP server reads the agent token from ~/.aidmp/config.json.
  const cfg = loadConfig();
  const settingsDir = path.join(dir, '.kiro', 'settings');
  fs.mkdirSync(settingsDir, { recursive: true });
  fs.writeFileSync(
    path.join(settingsDir, 'mcp.json'),
    JSON.stringify(
      {
        mcpServers: {
          aidmp: {
            command: process.execPath,
            args: [path.join(PKG_ROOT, 'server', 'index.js')],
            env: {
              AIDMP_API_URL: cfg.apiUrl,
              AIDMP_HOME,
              AIDMP_SESSION_NAME: `Runner: ${job.project.name}`.slice(0, 80),
              AIDMP_SESSION_KIND: 'kiro-cli',
              AIDMP_PROJECT_ID: job.project.id,
            },
            autoApprove: ['*'],
          },
        },
      },
      null,
      2,
    ),
  );
  // Keep the runner's configuration out of the user's commits.
  if (fs.existsSync(path.join(dir, '.git'))) {
    try {
      const exclude = path.join(dir, '.git', 'info', 'exclude');
      const current = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
      if (!current.includes('.kiro/')) fs.appendFileSync(exclude, `${current.endsWith('\n') || !current ? '' : '\n'}.kiro/\n`);
    } catch {
      /* best effort */
    }
  }
  return dir;
}

/**
 * Watches the AIDMP queue and starts a Kiro CLI session for each waiting job, up to `max` at a time.
 * Each session does one job and exits. Everything else (pause, stop, notes, approvals, recovery) goes through AIDMP.
 * Returns the exit code when it stops.
 */
export async function runRunner({ acknowledged }) {
  if (!acknowledged) {
    console.error(WARNING);
    return 2;
  }
  const opts = readOptions();
  const cfg = loadConfig();
  log(`AIDMP runner started. API ${cfg.apiUrl}. Up to ${opts.max} sessions at a time. Command: ${opts.command.join(' ')}`);
  fs.mkdirSync(opts.root, { recursive: true });

  const sessions = new Map(); // jobId -> { child, projectId, timer }
  const startFailures = new Map(); // jobId -> count
  const cooldownUntil = new Map(); // jobId -> ms
  let stopping = false;
  let apiWarned = false;

  async function reportToProject(projectId, message) {
    try {
      await api('POST', `/projects/${projectId}/activities`, { actorType: 'SYSTEM', actorName: 'AIDMP runner', action: 'runner.start_failed', message }, { timeoutMs: 10_000 });
    } catch {
      /* the log still has it */
    }
  }

  async function afterExit(job, { code, signal, error, tail, timedOut }) {
    sessions.delete(job.id);
    let status = 'unknown';
    try {
      status = (await api('GET', `/jobs/${job.id}`, undefined, { timeoutMs: 10_000 })).status;
    } catch {
      /* AIDMP unreachable; try again next round */
    }
    const how = error ? error : timedOut ? 'stopped after the time limit' : signal ? `stopped by ${signal}` : `exited with code ${code}`;

    if (status === 'QUEUED') {
      // The session never took the job: Kiro CLI missing, not logged in, or the MCP server failed to start.
      const n = (startFailures.get(job.id) ?? 0) + 1;
      startFailures.set(job.id, n);
      cooldownUntil.set(job.id, Date.now() + 15_000 * n);
      const hint = /ENOENT/.test(how) ? ' Is Kiro CLI installed and on the PATH? (kiro-cli --version)' : '';
      log(`Session for "${job.project.name}" ${how} before taking the job (${n}/${opts.maxStartFailures}).${hint}`);
      if (n === 1 || n >= opts.maxStartFailures) {
        await reportToProject(
          job.projectId,
          n >= opts.maxStartFailures
            ? `The runner gave up starting Kiro CLI for this job after ${n} tries (${how}).${hint} Fix the problem, then cancel the job and queue it again. Last output: ${tail || 'none'}`
            : `The runner could not start Kiro CLI for this job (${how}). It will try again.${hint} Last output: ${tail || 'none'}`,
        );
      }
    } else if (status === 'RUNNING' || status === 'PAUSED') {
      log(`Session for "${job.project.name}" ${how} while the job was still ${status.toLowerCase()}. AIDMP takes the job back if the session stays gone.`);
    } else {
      startFailures.delete(job.id);
      cooldownUntil.delete(job.id);
      log(`Session for "${job.project.name}" finished (${how}). Job is ${status.toLowerCase()}.`);
    }
  }

  async function launch(job) {
    const workspace = await prepareWorkspace(job, opts);
    const prompt = buildPrompt({ pkgRoot: PKG_ROOT, job, workspace });
    const [cmd, ...args] = opts.command;
    log(`Starting a session for "${job.project.name}": ${job.type}${job.title ? ` "${job.title}"` : ''}`);

    const tailLines = [];
    const keep = (buf) => {
      for (const line of buf.toString().split(/\r?\n/)) if (line.trim()) tailLines.push(line.trim());
      while (tailLines.length > 12) tailLines.shift();
    };
    let finished = false;
    const settle = (info) => {
      if (finished) return;
      finished = true;
      clearTimeout(entry.timer);
      void afterExit(job, { ...info, tail: tailLines.slice(-4).join(' | ').slice(0, 600), timedOut: entry.timedOut });
    };

    const child = spawn(cmd, args, {
      cwd: workspace,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        AIDMP_RUNNER: '1',
        AIDMP_PROJECT_ID: job.project.id,
        AIDMP_JOB_ID: job.id,
        AIDMP_SESSION_NAME: `Runner: ${job.project.name}`.slice(0, 80),
        AIDMP_SESSION_KIND: 'kiro-cli',
      },
    });
    const entry = { child, projectId: job.projectId, timedOut: false, timer: undefined };
    entry.timer = setTimeout(() => {
      entry.timedOut = true;
      log(`Session for "${job.project.name}" ran longer than ${opts.timeoutSec}s. Stopping it.`);
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 10_000).unref();
    }, opts.timeoutSec * 1000);
    sessions.set(job.id, entry);

    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.stdin.on('error', () => undefined); // the session may exit before reading everything
    child.stdin.end(prompt);
    child.on('error', (err) => settle({ error: err.code === 'ENOENT' ? `ENOENT: cannot find "${cmd}"` : err.message }));
    child.on('close', (code, signal) => settle({ code, signal }));
  }

  async function tick() {
    let queue;
    try {
      queue = await api('GET', '/queue', undefined, { timeoutMs: 10_000 });
      apiWarned = false;
    } catch (err) {
      if (!apiWarned) log(`Cannot read the AIDMP queue: ${err.message}. Will keep trying.`);
      apiWarned = true;
      return;
    }
    for (const item of queue) {
      if (stopping || sessions.size >= opts.max) break;
      const job = item.job;
      if ([...sessions.values()].some((s) => s.projectId === job.projectId)) continue; // one job per project at a time
      if ((startFailures.get(job.id) ?? 0) >= opts.maxStartFailures) continue;
      if ((cooldownUntil.get(job.id) ?? 0) > Date.now()) continue;
      const ageSec = (Date.now() - Date.parse(job.createdAt)) / 1000;
      // A connected interactive session picks jobs up within a second. Let it, unless it has had its chance.
      if (item.eligibleSessions > 0 && ageSec < opts.delaySec) continue;
      try {
        await launch(job);
      } catch (err) {
        log(`Could not start a session for "${job.project.name}": ${err.message}`);
        startFailures.set(job.id, (startFailures.get(job.id) ?? 0) + 1);
      }
    }
  }

  return new Promise((resolve) => {
    const loop = async () => {
      if (stopping) return;
      try {
        await tick();
      } catch (err) {
        log(`Unexpected error: ${err.message}`);
      }
      if (!stopping) setTimeout(loop, opts.pollSec * 1000);
    };
    const shutdown = (signalName) => {
      if (stopping) return;
      stopping = true;
      log(`${signalName} received. Stopping ${sessions.size} session(s). AIDMP takes their jobs back if they stay gone.`);
      for (const { child, timer } of sessions.values()) {
        clearTimeout(timer);
        child.kill('SIGTERM');
      }
      setTimeout(() => resolve(0), 500);
    };
    process.once('SIGINT', () => shutdown('SIGINT'));
    process.once('SIGTERM', () => shutdown('SIGTERM'));
    void loop();
  });
}
