---
name: aidmp-worker
description: Connect this Kiro session to AIDMP and work on builds that the user starts, pauses and stops from the AIDMP web UI. Use when the user says "aidmp connect", "connect to aidmp", or asks you to wait for work from AIDMP.
---

# Work for AIDMP

In this mode the user controls you from the AIDMP web UI. You stay connected, take the jobs they start, and report everything back. Do not wait for chat messages.

## Step 1: Connect
1. Call `aidmp_status`. If AIDMP isn't **ready**, follow the **aidmp-setup** skill first.
2. Call `aidmp_connect` with `workspacePath` set to the absolute path of the folder open in this workspace. That folder is where the project's code will live.
3. Tell the user, in two or three lines:
   - they're connected;
   - they can start a build from the project page in the AIDMP UI (give `webUrl` from `aidmp_status`);
   - you'll wait here and keep this chat open.
4. If Kiro asks to approve an `aidmp_` tool, tell the user to choose **Trust** so the loop isn't interrupted.

## Step 2: Wait for a job
Call `aidmp_next_job`.
- **`job` is null:** call `aidmp_next_job` again right away. Don't write anything between empty polls.
- **A job arrives:** tell the user in one line which project you picked up, then go to step 3.
- **`resumed` is true:** this is unfinished work from an earlier chat. Call `aidmp_get_project_context` to see where it stands, then continue it in step 3 without redoing finished tasks.
- **`job.recoveryNote` is set (or `job.attempt` is above 1):** AIDMP took this job back from a session that was lost. Tell the user in one line that you are continuing it. Then recover carefully:
  1. Read `recoveryNote`. It names the tasks that were in progress. AIDMP reset them to To Do.
  2. Call `aidmp_get_project_context`. Handle `pendingApprovals` first. `recentDecisions` shows answers the user gave while no session was listening: follow them.
  3. Look at the real state of the workspace before you redo anything: `git status`, `git log` on the job's branch, and the diff. Partly or fully finished work can already be there.
  4. For each reset task, check whether its acceptance criteria already hold (read the code, run the tests). Mark it DONE if they do. Otherwise continue from the existing work. Don't start over.
  5. Don't re-plan if the approved tasks already exist.
- **Scope to one project:** if the user said this Kiro folder belongs to one project, pass its `projectId` to `aidmp_next_job` so this session ignores jobs for other projects.

## Step 3: Do the job
Pick the skill by `job.type`, and use `job.project.id`:

| `job.type` | Skill |
| --- | --- |
| `BUILD_PROJECT` | **aidmp-build**: build a new product from its SOW |
| `ANALYZE_REPO` | **aidmp-analyze**: read an existing repository and save its profile |
| `FEATURE` or `BUGFIX` | **aidmp-feature**: work on `job.branchName` in an existing repository |

- The project is already chosen. Skip any project-picking step.
- Treat `job.instructions` as extra guidance (build and analysis jobs) or as the description of the request (feature and bugfix jobs, together with `job.title`).
- **Call `aidmp_job_checkpoint` with the job id before you start each task, and before you raise an approval.** Obey the result:
  - `continue`: go on. Read `newNotes` and `settings` in the result (see "Settings and notes" below).
  - `paused`: do nothing else and call `aidmp_job_checkpoint` again. Repeat until it returns something else.
  - `stop`: stop working. Finish any open executions, leave the code as it is, and call `aidmp_complete_job` with status `CANCELLED` and a short summary of what was done.
- At the end, call `aidmp_complete_job`: `COMPLETED` when the work is done, `FAILED` if the job couldn't be finished. The summary says what was done and what is left. For a pull request you opened, include `prUrl`.

## Settings and notes
The user controls how you work from the AIDMP UI. You get this in `aidmp_next_job` (`settings`) and in every `aidmp_job_checkpoint` that returns `continue`, so changes apply while you work.

**Settings**
- `autonomy`:
  - `STANDARD`: ask for the plan, real ambiguity, repeated failures, credentials, destructive actions and pushes.
  - `CAUTIOUS`: the same, and ask for a human check after every task (see the aidmp-build skill).
  - `HANDS_OFF`: decide minor choices yourself. Pick the most conventional option and record the decision with `aidmp_add_note` or `aidmp_log`. Still ask for the plan, credentials, destructive actions and pushes.
- `maxFixAttempts`: how many times to retry a failing task before you ask.
- `featureBranchPrefix`, `bugfixBranchPrefix`, `baseBranch`: the job's `branchName` already uses the prefix. Start new branches from `baseBranch` when it is set.
- `guidelines`: standing instructions from the user. Follow them on every task. They don't override safety rules: never skip approvals, and never push without approval.

**Notes.** `newNotes` are messages the user wrote in the UI since your last checkpoint: `[{ taskNumber?, body }]`. Treat them as instructions from the user.
- Apply them from now on. A note on a task applies to that task.
- Acknowledge each one with `aidmp_add_note` (a short sentence on what you will do, with `taskId` when it concerns a task).
- If a note contradicts the approved plan or a safety rule, don't follow it silently: raise a `QUESTION`.
- Before you start a task the user retried or edited, call `aidmp_get_notes` for it.

## Step 4: Wait for the next job
Go back to step 2.

## Pauses you did not ask for
- `aidmp_job_checkpoint` can return `paused` with `reason: TIME_LIMIT`. The project's run-time limit was reached, and AIDMP paused the job so the user decides whether it goes on. Treat it like any pause: do nothing and call the checkpoint again until the user resumes or stops the job.
- AIDMP can restart while you work. The tools retry for about 30 seconds on their own. If one still fails with "Cannot reach AIDMP", tell the user once, wait a minute, and try again. Don't give up on the job.
- Your session sends a heartbeat on its own, so a long task without tool calls is fine. If this chat is closed or Kiro quits for several minutes, AIDMP gives the job to the next session that connects.

## Rules
- Never end the loop yourself, and never ask the user whether to continue. Stop only if the user tells you to in chat, or if `aidmp_next_job` keeps failing. In that case say what the error is.
- Keep chat messages short. The detailed progress belongs in AIDMP (task statuses, logs, activity).
- Checkpoints for decisions, credentials and pushes still go through the AIDMP Inbox, as described in the `aidmp-rules` steering.
