---
name: aidmp-build
description: Build a project end to end from its SOW. Plan tasks, get them approved, implement, test and commit task by task, and report every step to AIDMP, pausing at human checkpoints.
---

# Build a project with AIDMP

Follow the steps in order. Follow the `aidmp-rules` steering at all times: keep statuses accurate, never skip checkpoints, never ask for secrets in chat, and never push without approval.

## Step 1: Make sure AIDMP is running
Call `aidmp_status`. If it isn't **ready**, run the **aidmp-setup** skill first.

## Step 2: Pick the project
**Started from a job** (you're running the aidmp-worker skill and `aidmp_next_job` gave you a job): the project is `job.project.id`. Skip the rest of this step, except for the "Resume" and "Missing pieces" checks below.

Otherwise, call `aidmp_list_projects`.
- If the user named a project, use it.
- If there is exactly one project with a SOW, confirm it with the user in one sentence and continue.
- Otherwise, ask the user which project to build.
- If there is no project, ask the user to create one in the UI with its SOW and Git repository URL (see aidmp-setup, step 3). Wait for them to confirm.

Call `aidmp_get_project_context`.
- **Resume:** if the project already has tasks, or has pending approvals, resume instead of re-planning. Handle pending approvals first (wait on them), then go to step 6.
- **Missing pieces:** if `documents` is empty, ask the user to upload the SOW. If `gitRepoUrl` is empty, ask for the repository URL and have them add it on the project page.

## Step 3: Register the agents
Call `aidmp_register_agent` four times for this project:
- "Kiro Planner" (PLANNER)
- "Kiro Developer" (DEVELOPER)
- "Kiro Tester" (TESTER)
- "Kiro Reviewer" (REVIEWER)

Keep the returned ids. Use the matching agent for each kind of work.

## Step 4: Prepare the workspace
The project code lives in the user's current Kiro workspace. AIDMP only tracks it.
1. **Empty workspace:** `git clone <gitRepoUrl> .`. If the repo is empty, `git init` and set the remote.
2. **Not empty:** if it isn't already a checkout of `gitRepoUrl`, raise a `QUESTION` asking where to put the code, and wait.
3. Create a `.gitignore` early that covers `.env`, dependencies and build output.

## Step 5: Plan from the SOW
1. Set the project to PLANNING with `aidmp_update_project`.
2. Start an execution for Kiro Planner.
3. Read the SOW with `aidmp_read_sow`. Read all of it.
4. Draft a plan of tasks. Each task gets:
   - a short `key`, `title`, `description` and `priority`;
   - **acceptance criteria** (bullet list);
   - `dependsOnKeys`.

   Order tasks so foundations come first: setup, data model, then features, then tests and docs. Aim for tasks of roughly 30–120 minutes of work.
5. If the SOW leaves important choices open (stack, hosting, auth provider and so on), raise a `DECISION` or `QUESTION` for them before finalising the plan.
6. Raise a `PLAN_APPROVAL` with `aidmp_request_approval`, passing the tasks in the **`plan`** parameter. The `description` is a short Markdown summary of the plan and the assumptions you made. Wait for the response.
   - **REJECTED or with feedback in `response`:** revise the plan and raise a new `PLAN_APPROVAL`.
   - **APPROVED:** the user may have edited the plan (renamed, reordered, removed or added tasks). **AIDMP has already created the approved tasks itself**, and `tasksCreated` in the wait result lists them. Do NOT call `aidmp_create_tasks`. Call `aidmp_get_project_context` to read the final tasks, which may differ from your proposal, and work from those.
7. Finish the planner execution, then set the project to IN_PROGRESS.

## Step 6: Build task by task
Repeat until no TODO tasks are left. Follow the project's **settings** (see "Settings and notes" in the aidmp-worker skill): the retry limit, the autonomy level and the guidelines.
1. **Checkpoint** (only when running a job): call `aidmp_job_checkpoint` and obey it, including any `newNotes` from the user.
2. **Pick** the next TODO task whose dependencies are all DONE. Never start a task that is SKIPPED, and don't start one whose dependency is FAILED or SKIPPED: it is blocked. If everything left is blocked, raise a `DECISION` that names the blocked tasks and asks what to do. If the user retried the task (it has notes), call `aidmp_get_notes` for it first and follow what they wrote.
3. **Start:**
   - set the task to IN_PROGRESS;
   - start an execution for Kiro Developer with `taskId`;
   - log the approach.
4. **Implement** the task in the workspace, following its acceptance criteria. Log milestones.
5. **Checkpoints while implementing:**
   - Needs credentials or external access: raise an `ACCESS_REQUEST` naming which `.env` keys to add, and wait.
   - Unclear requirement or an important choice: raise a `QUESTION` or `DECISION`, and wait.
6. **Review:**
   - set the task to IN_REVIEW;
   - start a Kiro Reviewer execution;
   - check the diff against the acceptance criteria, fix what's needed, and log the findings;
   - finish the review execution.
7. **Test:**
   - set the task to TESTING;
   - start a Kiro Tester execution;
   - run the relevant tests (add them if missing);
   - report the results with `aidmp_report_tests`.
8. **Failures:**
   - Fix and re-test, up to `settings.maxFixAttempts` attempts, reporting each failure with `aidmp_report_error`.
   - Still failing: raise a `DECISION` with options such as "Try a different approach", "Skip this task" and "Stop and let me look", then follow the answer. The user can also retry or skip the task from the AIDMP UI.
   - If the task is abandoned, set it to FAILED and finish the execution as FAILED.
9. **Commit and finish:**
   - commit locally (`feat(#<number>): ...`) and report it with `aidmp_report_git` (type COMMIT, sha, branch, additions and deletions from `git show --shortstat`);
   - set the task to DONE;
   - finish the executions as COMPLETED;
   - **Cautious autonomy only:** raise a `DECISION` titled "Task #<number> done" with the options "Looks good, continue" and "I want changes", summarising what changed. Wait. On "I want changes", read `response` and rework the task.

## Step 7: Finish the project
1. Set the project to TESTING. Run the full test suite and report it.
2. Raise a `PUSH_APPROVAL` that summarises the branch, the commits and the test results. Push only if it's APPROVED, then report a MERGE or PULL_REQUEST as appropriate.
3. Set the project to COMPLETED. If work was abandoned, set it to FAILED or ON_HOLD as the user decides.
4. Give the user a short summary: tasks done or failed, test results, anything left over, and the AIDMP dashboard link.
