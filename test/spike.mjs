#!/usr/bin/env node
/** Verifies the spike tools themselves (not Kiro): a client loops like the skill tells an agent to. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aidmp-spike-'));
const client = new Client({ name: 'spike-test', version: '0.0.1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.resolve('server/index.js')], env: { ...process.env, AIDMP_HOME: home }, stderr: 'ignore' }));
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const t = r.content[0].text;
  try { return { isError: !!r.isError, data: JSON.parse(t) }; } catch { return { isError: !!r.isError, data: t }; }
};
let ok = true;
const check = (n, c, x) => { console.log(`  ${c ? '✓' : '✗'} ${n}`, c ? '' : JSON.stringify(x)); ok &&= c; };

const { tools } = await client.listTools();
check('22 tools registered (19 product + 3 spike)', tools.length === 22, tools.map((t) => t.name));
check('next_job before start is a tool error', (await call('aidmp_spike_next_job')).isError);
const start = await call('aidmp_spike_start', { jobs: 3, waitSec: 1, payloadKb: 2 });
check('start', start.data.started === true, start);
let n = 0;
for (;;) {
  const j = await call('aidmp_spike_next_job');
  if (j.data.done) break;
  n++;
  if (n === 1) check('job has instruction and 2 KB filler', /job-1\.txt/.test(j.data.instruction) && j.data.filler.length === 2048, j.data);
  await new Promise((r) => setTimeout(r, 200)); // pretend to work
}
check('3 jobs handed out then done', n === 3, n);
const rep = await call('aidmp_spike_report');
check('report', rep.data.jobsCompleted === 3 && rep.data.finished && rep.data.stallsOver120s === 0 && rep.data.agentTimePerJobSec.avg >= 0.2, rep.data);
console.log(JSON.stringify(rep.data));
await client.close();
fs.rmSync(home, { recursive: true, force: true });
console.log(ok ? 'SPIKE TOOLS OK' : 'SPIKE TOOLS FAILED');
process.exit(ok ? 0 : 1);
