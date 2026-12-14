import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Public AIDMP repository the power installs and runs in Docker. */
export const DEFAULT_REPO_URL = 'https://github.com/UDAYKIRAN2725/AIDMP.git';

export const AIDMP_HOME = process.env.AIDMP_HOME || path.join(os.homedir(), '.aidmp');
const CONFIG_FILE = path.join(AIDMP_HOME, 'config.json');

/**
 * Persistent local settings, created by `aidmp_setup`:
 * ports, the generated agent API token and DB password. Env vars override for advanced use.
 */
export function loadConfig() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    /* first run */
  }
  const apiPort = Number(saved.apiPort ?? 4000);
  const webPort = Number(saved.webPort ?? 8080);
  return {
    repoUrl: process.env.AIDMP_REPO_URL || saved.repoUrl || DEFAULT_REPO_URL,
    repoRef: process.env.AIDMP_REPO_REF || saved.repoRef || 'main',
    appDir: process.env.AIDMP_APP_DIR || saved.appDir || path.join(AIDMP_HOME, 'app'),
    apiPort,
    webPort,
    apiUrl: (process.env.AIDMP_API_URL || saved.apiUrl || `http://localhost:${apiPort}/api`).replace(/\/$/, ''),
    webUrl: saved.webUrl || `http://localhost:${webPort}`,
    token: process.env.AIDMP_TOKEN ?? saved.token ?? '',
    dbPassword: saved.dbPassword,
  };
}

export function saveConfig(patch) {
  fs.mkdirSync(AIDMP_HOME, { recursive: true });
  const current = (() => {
    try {
      return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    } catch {
      return {};
    }
  })();
  const next = { ...current, ...patch };
  // Contains the agent token: readable by the current user only (ignored on Windows).
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}

export const newSecret = () => randomBytes(24).toString('base64url');
