#!/usr/bin/env node
/**
 * Exercises aidmp_setup → aidmp_status (until ready) → aidmp_stop through MCP, using real Docker.
 *   AIDMP_APP_DIR=<aidmp checkout> node test/setup-e2e.mjs [apiPort] [webPort]
 * Uses a temporary AIDMP_HOME so it never touches ~/.aidmp.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const apiPort = Number(process.argv[2] ?? 4100);
const webPort = Number(process.argv[3] ?? 8090);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aidmp-setup-'));
const client = new Client({ name: 'aidmp-setup-e2e', version: '0.0.1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.resolve('server/index.js')], env: { ...process.env, AIDMP_HOME: home }, stderr: 'ignore' }));
const call = async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text.replace(/^Error: /, '"').replace(/$/, ''));

const t0 = Date.now();
const raw = await client.callTool({ name: 'aidmp_setup', arguments: { apiPort, webPort } });
console.log('setup:', raw.content[0].text.slice(0, 300));
let status;
for (let i = 0; i < 120; i++) {
  status = JSON.parse((await client.callTool({ name: 'aidmp_status', arguments: {} })).content[0].text);
  if (status.status !== 'starting') break;
  await new Promise((r) => setTimeout(r, 5000));
}
console.log(`status after ${Math.round((Date.now() - t0) / 1000)}s:`, JSON.stringify(status).slice(0, 500));
const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
console.log('token generated:', typeof cfg.token === 'string' && cfg.token.length > 20);

// Token is enforced: unauthenticated agent write must be rejected, authenticated one accepted via MCP.
const unauth = await fetch(`http://localhost:${apiPort}/api/approvals`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
console.log('unauthenticated agent write status:', unauth.status);
const projects = await client.callTool({ name: 'aidmp_list_projects', arguments: {} });
console.log('list via MCP ok:', !projects.isError);

const stop = await client.callTool({ name: 'aidmp_stop', arguments: {} });
console.log('stop:', stop.content[0].text.slice(0, 200));
await client.close();
fs.rmSync(home, { recursive: true, force: true });
void call;
console.log(status.status === 'ready' && unauth.status === 401 && !projects.isError && !stop.isError ? 'SETUP E2E PASSED' : 'SETUP E2E FAILED');
