import fs from 'node:fs';
import path from 'node:path';

/** Reads a skill or steering file from the package and drops its YAML front matter. */
function readInstructions(pkgRoot, relative) {
  const text = fs.readFileSync(path.join(pkgRoot, relative), 'utf8').replace(/\r\n/g, '\n');
  return text.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
}

const SKILL_FOR_JOB = {
  BUILD_PROJECT: 'aidmp-build',
  ANALYZE_REPO: 'aidmp-analyze',
  FEATURE: 'aidmp-feature',
  BUGFIX: 'aidmp-feature',
};

/**
 * The instruction a runner-started Kiro CLI session receives on stdin. It is self-contained: the skills and rules are
 * included, so the session works whether or not the AIDMP power is installed for the CLI.
 */
export function buildPrompt({ pkgRoot, job, workspace }) {
  const skill = SKILL_FOR_JOB[job.type];
  const parts = [
    `You are an AIDMP agent session started by the AIDMP runner. Nobody is typing in this session: the user controls everything from the AIDMP web UI.`,
    '',
    '# Your assignment',
    `Do exactly ONE job and then stop.`,
    `- Job: ${job.id} (${job.type}${job.title ? `: ${job.title}` : ''})`,
    `- Project: ${job.project.name} (id ${job.project.id})`,
    `- Workspace (your current folder): ${workspace}`,
    '',
    '1. Call `aidmp_connect` with `workspacePath` set to the workspace above and `projectId` set to the project id above.',
    '2. Call `aidmp_next_job` with the same `projectId`. It returns the job above. If it returns no job, call it again a few times (up to about 3 minutes), then stop.',
    `3. Do the job by following the "${skill}" instructions below, together with the settings and notes rules of "aidmp-worker".`,
    '4. Finish with `aidmp_complete_job`, then STOP. Do NOT call `aidmp_next_job` again, and ignore the parts of the aidmp-worker skill about looping and waiting for more jobs.',
    '',
    'There is no human in this chat: never ask a question here. Anything that needs a person (plan approval, a decision, credentials, a push) goes through `aidmp_request_approval` and `aidmp_wait_for_approval`; keep waiting for the answer.',
    'The workspace was prepared by the runner. If it is a git checkout of the project repository, continue in it. The `.kiro` folder is runner configuration: ignore it and never commit it. If the workspace is not a checkout of the repository, raise an `aidmp_request_approval` of type ACCESS_REQUEST or QUESTION and wait.',
    '',
    '# Rules (steering)',
    readInstructions(pkgRoot, 'dev.kiro/steering/aidmp-rules.md'),
    '',
    '# Skill: aidmp-worker',
    readInstructions(pkgRoot, 'skills/aidmp-worker/SKILL.md'),
    '',
    `# Skill: ${skill}`,
    readInstructions(pkgRoot, `skills/${skill}/SKILL.md`),
  ];
  // The feature skill refers to the analyse steps when no profile exists, and every skill refers to aidmp-build for the task loop.
  if (skill === 'aidmp-feature') parts.push('', '# Skill: aidmp-analyze', readInstructions(pkgRoot, 'skills/aidmp-analyze/SKILL.md'), '', '# Skill: aidmp-build (task loop, step 6)', readInstructions(pkgRoot, 'skills/aidmp-build/SKILL.md'));
  return parts.join('\n');
}
