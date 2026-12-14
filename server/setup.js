import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { AIDMP_HOME, loadConfig, newSecret, saveConfig } from './config.js';
import { isHealthy } from './api.js';

const exec = promisify(execFile);
const LOG_FILE = path.join(AIDMP_HOME, 'setup.log');

/** In-memory state of the background `docker compose up` started by this MCP server process. */
let job = null; // { startedAt, exitCode: number|null, error?: string }

async function run(cmd, args, opts = {}) {
  try {
    const { stdout } = await exec(cmd, args, { windowsHide: true, timeout: 120_000, ...opts });
    return stdout.trim();
  } catch (err) {
    const msg = (err.stderr || err.message || '').toString().trim().split('\n').slice(-5).join('\n');
    throw new Error(`\`${cmd} ${args.join(' ')}\` failed: ${msg}`);
  }
}

export async function checkPrerequisites() {
  const result = {};
  try {
    result.git = await run('git', ['--version']);
  } catch {
    throw new Error('Git is not installed or not on PATH. Install Git and try again.');
  }
  try {
    result.docker = await run('docker', ['version', '--format', '{{.Server.Version}}']);
  } catch {
    throw new Error('Docker is not running (or not installed). Start Docker Desktop and try again.');
  }
  try {
    result.compose = await run('docker', ['compose', 'version', '--short']);
  } catch {
    throw new Error('Docker Compose v2 is not available. Update Docker Desktop.');
  }
  return result;
}

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.setTimeout(1000);
    socket.once('connect', () => (socket.destroy(), resolve(true)));
    socket.once('timeout', () => (socket.destroy(), resolve(false)));
    socket.once('error', () => resolve(false));
  });
}

function readEnvFile(file) {
  try {
    return Object.fromEntries(
      fs
        .readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/))
        .filter(Boolean)
        .map((m) => [m[1], m[2].trim()]),
    );
  } catch {
    return {};
  }
}

function tailLog(lines = 25) {
  try {
    return fs.readFileSync(LOG_FILE, 'utf8').split(/\r?\n/).filter(Boolean).slice(-lines).join('\n');
  } catch {
    return '';
  }
}

/**
 * Clone (or update) AIDMP, write its Docker .env, and start `docker compose up -d --build` in the background.
 * Returns immediately; poll `getStatus()` until ready. The first build takes a few minutes.
 */
export async function startSetup({ apiPort, webPort, seedDemoData = false, update = false }) {
  const prereq = await checkPrerequisites();
  const cfg = loadConfig();
  const ports = { apiPort: apiPort ?? cfg.apiPort, webPort: webPort ?? cfg.webPort };
  const portsChanged = ports.apiPort !== cfg.apiPort || ports.webPort !== cfg.webPort;

  if (!portsChanged && !update && (await isHealthy())) {
    return { status: 'ready', message: 'AIDMP is already running.', webUrl: cfg.webUrl, apiUrl: cfg.apiUrl };
  }
  if (job && job.exitCode === null) {
    return { status: 'starting', message: 'Setup is already in progress. Poll aidmp_status.' };
  }

  // Clone or update the AIDMP repository.
  fs.mkdirSync(AIDMP_HOME, { recursive: true });
  const hasRepo = fs.existsSync(path.join(cfg.appDir, 'docker-compose.yml'));
  if (!hasRepo) {
    if (fs.existsSync(cfg.appDir) && fs.readdirSync(cfg.appDir).length > 0) {
      throw new Error(`${cfg.appDir} exists but is not an AIDMP checkout. Remove it or set AIDMP_APP_DIR.`);
    }
    await run('git', ['clone', '--depth', '1', '--branch', cfg.repoRef, cfg.repoUrl, cfg.appDir], { timeout: 300_000 });
  } else if (update) {
    await run('git', ['-C', cfg.appDir, 'pull', '--ff-only'], { timeout: 300_000 });
  }

  // Refuse ports that something else is using (unless it is our own running stack).
  if (!(await isHealthy())) {
    for (const [name, port] of Object.entries(ports)) {
      if (await portInUse(port)) {
        throw new Error(`Port ${port} (${name}) is already in use by another program. Re-run aidmp_setup with a different ${name}.`);
      }
    }
  }

  // Secrets are generated once and kept in ~/.aidmp/config.json (never in the repo).
  // Reuse values from an existing .env: the Postgres volume keeps the password it was first created with.
  const previous = readEnvFile(path.join(cfg.appDir, '.env'));
  const token = cfg.token || previous.AGENT_API_TOKEN || newSecret();
  const dbPassword = cfg.dbPassword || previous.AIDMP_DB_PASSWORD || newSecret();
  saveConfig({
    repoUrl: cfg.repoUrl,
    repoRef: cfg.repoRef,
    appDir: cfg.appDir,
    ...ports,
    apiUrl: `http://localhost:${ports.apiPort}/api`,
    webUrl: `http://localhost:${ports.webPort}`,
    token,
    dbPassword,
  });
  const envFile = [
    '# Written by the AIDMP Kiro power (aidmp_setup). Edit ~/.aidmp/config.json instead.',
    `AIDMP_API_PORT=${ports.apiPort}`,
    `AIDMP_WEB_PORT=${ports.webPort}`,
    `AGENT_API_TOKEN=${token}`,
    `AIDMP_DB_PASSWORD=${dbPassword}`,
    `AIDMP_SEED_DEMO_DATA=${seedDemoData ? 'true' : 'false'}`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(cfg.appDir, '.env'), envFile, { mode: 0o600 });

  // Start the stack in the background so this tool call returns quickly.
  const out = fs.openSync(LOG_FILE, 'w');
  job = { startedAt: new Date().toISOString(), exitCode: null };
  const child = spawn('docker', ['compose', 'up', '-d', '--build'], { cwd: cfg.appDir, stdio: ['ignore', out, out], windowsHide: true });
  child.on('exit', (code) => {
    job.exitCode = code ?? 1;
    fs.closeSync(out);
  });
  child.on('error', (err) => {
    job.exitCode = 1;
    job.error = err.message;
  });

  return {
    status: 'starting',
    message: 'Building and starting AIDMP in Docker. The first build takes a few minutes. Poll aidmp_status until it reports ready.',
    prerequisites: prereq,
    appDir: cfg.appDir,
    webUrl: `http://localhost:${ports.webPort}`,
  };
}

export async function getStatus() {
  const cfg = loadConfig();
  if (await isHealthy()) {
    return { status: 'ready', webUrl: cfg.webUrl, apiUrl: cfg.apiUrl, tokenConfigured: !!cfg.token };
  }
  if (job && job.exitCode === null) {
    return { status: 'starting', since: job.startedAt, log: tailLog(15) };
  }
  if (job && job.exitCode !== 0) {
    return { status: 'failed', exitCode: job.exitCode, error: job.error, log: tailLog(40) };
  }
  if (job && job.exitCode === 0) {
    // Containers are up but the API health check has not passed yet (migrations still running).
    return { status: 'starting', message: 'Containers started; waiting for the API health check.', log: tailLog(5) };
  }
  return { status: 'not_running', message: 'AIDMP is not running. Call aidmp_setup.', apiUrl: cfg.apiUrl };
}

export async function stopStack() {
  const cfg = loadConfig();
  if (!fs.existsSync(path.join(cfg.appDir, 'docker-compose.yml'))) throw new Error('AIDMP is not installed.');
  // `down` without -v keeps the database and workspaces volumes.
  await run('docker', ['compose', 'down'], { cwd: cfg.appDir, timeout: 180_000 });
  return { status: 'stopped', message: 'AIDMP stopped. Data is kept in Docker volumes.' };
}
