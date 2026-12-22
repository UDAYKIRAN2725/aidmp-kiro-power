/**
 * PHASE 0 DIAGNOSTIC (temporary): tests whether an agent session can run a long "ask for work, do it, repeat"
 * loop unattended, which is the basis of UI-driven development. Not part of the product; remove after Phase 0.
 *
 * aidmp_spike_start  → configure a run (number of jobs, wait per job, filler size)
 * aidmp_spike_next_job → waits like a real job queue would, then returns a small synthetic job
 * aidmp_spike_report → timing summary to paste back (gaps show stalls, long waits show tool time-outs)
 */
import fs from 'node:fs';
import path from 'node:path';
import { AIDMP_HOME } from './config.js';

const LOG = path.join(AIDMP_HOME, 'spike.log');
const FILLER = 'Background notes for the spike, safe to ignore. ';

/** @type {null | {startedAt:number, jobs:number, waitSec:number, payloadKb:number, n:number, lastReturnAt:number|null, gaps:number[], waits:number[]}} */
let run = null;

const log = (entry) => {
  try {
    fs.mkdirSync(AIDMP_HOME, { recursive: true });
    fs.appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), ...entry }) + '\n');
  } catch {
    /* diagnostics only */
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function registerSpikeTools(tool, z) {
  tool(
    'aidmp_spike_start',
    'DIAGNOSTIC (Phase 0). Start a job-loop spike run. Resets previous spike data.',
    {
      jobs: z.number().int().min(1).max(500).optional().describe('How many jobs to hand out (default 30)'),
      waitSec: z.number().int().min(0).max(300).optional().describe('Seconds each aidmp_spike_next_job call waits before returning (default 20). Raise it to find the tool time-out.'),
      payloadKb: z.number().int().min(0).max(50).optional().describe('Filler returned with each job, to grow the context like real work (default 3)'),
    },
    ({ jobs = 30, waitSec = 20, payloadKb = 3 }) => {
      run = { startedAt: Date.now(), jobs, waitSec, payloadKb, n: 0, lastReturnAt: null, gaps: [], waits: [] };
      fs.rmSync(LOG, { force: true });
      log({ event: 'start', jobs, waitSec, payloadKb });
      return { started: true, jobs, waitSec, payloadKb, next: 'Now loop: call aidmp_spike_next_job, do the instruction, repeat until done is true.' };
    },
  );

  tool(
    'aidmp_spike_next_job',
    'DIAGNOSTIC (Phase 0). Wait for the next job and return it. Returns {done:true} when no jobs are left. After doing a job, call this again immediately.',
    {},
    async () => {
      if (!run) throw new Error('No spike run. Call aidmp_spike_start first.');
      const calledAt = Date.now();
      // Time between the previous return and this call = how long the agent spent on the job (and any stall).
      if (run.lastReturnAt !== null) run.gaps.push(calledAt - run.lastReturnAt);
      if (run.n >= run.jobs) {
        log({ event: 'done', after: run.n });
        return { done: true, message: 'All jobs handed out. Call aidmp_spike_report and show the user the result.' };
      }
      await sleep(run.waitSec * 1000);
      run.n += 1;
      run.lastReturnAt = Date.now();
      run.waits.push(run.lastReturnAt - calledAt);
      log({ event: 'job', n: run.n, gapMs: run.gaps.at(-1) ?? null, waitedMs: run.waits.at(-1) });
      return {
        done: false,
        jobId: run.n,
        of: run.jobs,
        instruction: `Create the file spike/job-${run.n}.txt containing one line with the current time and the text "job ${run.n}". Do not ask the user anything and do not write a summary. Then immediately call aidmp_spike_next_job again.`,
        filler: FILLER.repeat(Math.ceil((run.payloadKb * 1024) / FILLER.length)).slice(0, run.payloadKb * 1024),
      };
    },
  );

  tool('aidmp_spike_report', 'DIAGNOSTIC (Phase 0). Timing summary of the spike run. Show the whole result to the user.', {}, () => {
    if (!run) throw new Error('No spike run.');
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    const sec = (ms) => Math.round(ms / 100) / 10;
    const gaps = run.gaps;
    return {
      jobsCompleted: run.n,
      jobsRequested: run.jobs,
      finished: run.n >= run.jobs,
      configuredWaitSec: run.waitSec,
      payloadKbPerJob: run.payloadKb,
      totalElapsedMin: Math.round((Date.now() - run.startedAt) / 6000) / 10,
      agentTimePerJobSec: gaps.length ? { avg: sec(sum(gaps) / gaps.length), max: sec(Math.max(...gaps)) } : null,
      stallsOver120s: gaps.filter((g) => g > 120_000).length,
      longestWaitSec: run.waits.length ? sec(Math.max(...run.waits)) : null,
      logFile: LOG,
    };
  });
}
