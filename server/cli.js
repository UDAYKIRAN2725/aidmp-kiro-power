#!/usr/bin/env node
/**
 * Single entry point of the package, so `npx github:UDAYKIRAN2725/aidmp-kiro-power` keeps starting the MCP server
 * and `... runner` starts the AIDMP runner.
 *
 *   aidmp-kiro-power            MCP server over stdio (what Kiro starts)
 *   aidmp-kiro-power runner     starts Kiro CLI sessions for queued jobs (see README)
 */
const [, , command, ...rest] = process.argv;

if (command === 'runner') {
  const { runRunner } = await import('../runner/runner.js');
  const acknowledged = rest.includes('--yes') || process.env.AIDMP_RUNNER_YES === 'true';
  process.exitCode = await runRunner({ acknowledged });
} else if (command === '--help' || command === '-h') {
  console.log('Usage:\n  aidmp-kiro-power            Start the AIDMP MCP server (stdio)\n  aidmp-kiro-power runner     Start Kiro CLI sessions for queued AIDMP jobs (add --yes to confirm unattended runs)');
} else {
  // Nothing may be printed to stdout here: it carries the MCP protocol.
  await import('./index.js');
}
