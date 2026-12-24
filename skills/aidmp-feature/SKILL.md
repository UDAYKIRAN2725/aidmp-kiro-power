---
name: aidmp-feature
description: Add a feature or fix a bug in an existing repository on its own branch. Analyse impact, get the plan approved, implement, test, and ask before pushing. Use for FEATURE and BUGFIX jobs.
---

# Feature or bugfix on an existing codebase

The job gives you `type` (`FEATURE` or `BUGFIX`), `title`, `instructions` (the description), `branchName`, and the project. Follow the `aidmp-rules` steering. Call `aidmp_job_checkpoint` before each step below that says **(checkpoint)**, and obey it.

## Step 1: Understand the project (checkpoint)
Call `aidmp_get_project_context`.
- **Profile present:** read it. Follow its conventions and use its commands.
- **No profile:** run the **aidmp-analyze** steps first and call `aidmp_save_profile`. Continue only when it's saved.

Register the agents you need with `aidmp_register_agent` (Planner, Developer, Tester, Reviewer).

## Step 2: Prepare the branch
- **Workspace empty:** `git clone <gitRepoUrl> .`. **Workspace holds this repository:** continue. **Something else:** raise a `QUESTION` and wait.
- If the working tree has uncommitted changes, raise a `DECISION` (stash them, commit them separately, or stop) and wait.
- Update the default branch (`profile.defaultBranch`, or the repository's default), then create `branchName` from it. If the branch already exists, check it out and continue there.
- Run the test command once and note any failures that **already exist**. They aren't yours to fix unless the user asks.
- Follow the project's **settings** from the job (see "Settings and notes" in the aidmp-worker skill): start from `settings.baseBranch` when it is set, retry failing tasks up to `settings.maxFixAttempts` times, apply `settings.guidelines`, and act on `newNotes` at every checkpoint.

**Recovered job** (`recoveryNote` is set): the branch and the approved tasks may already exist. Follow the recovery steps in the aidmp-worker skill, and skip steps 3 and 4's planning if the approved tasks exist. Continue the remaining tasks from the existing work on the branch.

## Step 3: Impact analysis and plan (checkpoint)
Start an execution for Kiro Planner. Read the code that the request touches: entry points, related modules, existing tests.

**Bugfix:** find the cause first. Reproduce the bug, preferably with a failing test, and state the cause.

Draft a **small plan** with real tasks (typically 2 to 6; more only if needed), each with a `key`, `title`, `description`, **acceptance criteria**, `priority`, `dependsOnKeys`. For a bugfix: reproduce with a test, fix, check for the same problem elsewhere. Include a task for tests and, if the project has docs, for docs.

Raise a `PLAN_APPROVAL` with `aidmp_request_approval`, passing the tasks in `plan`. The `description` is the **impact analysis** in Markdown:
- **Request:** one sentence.
- **Affected areas:** files and modules you will change, and why.
- **Risks:** anything that could break, and how you will check.
- **Assumptions and open questions.**

If something important is unclear or has several reasonable answers, raise a `QUESTION` or `DECISION` **before** the plan.

Wait for the response, as in aidmp-build step 5. **AIDMP creates the approved tasks itself.** Don't call `aidmp_create_tasks`. If the user rejects it, revise and raise a new plan.

## Step 4: Implement task by task
For each task, in dependency order, follow the task loop in the **aidmp-build** skill (step 6): checkpoint, set status IN_PROGRESS, implement, review, test, commit, set DONE.

Rules specific to existing code:
- **Stay on `branchName`.** Never commit to the default branch.
- **Follow the project's conventions** from the profile. Match the style of the surrounding code.
- **Change as little as the request needs.** No unrelated refactors or reformatting. If you spot something worth fixing, mention it in the job summary instead.
- **Tests:** add or update tests for what you change. Then run the **whole** test command, not just your tests. Report with `aidmp_report_tests`. Compare against the failures noted in step 2: new failures are yours to fix.
- **Commits:** small, one per task, message `feat(#<task number>): ...` or `fix(#<task number>): ...`. Report each with `aidmp_report_git`, using `branchName` as the branch.

## Step 5: Finish and ask before pushing (checkpoint)
1. Run the full test suite one last time and report it.
2. Raise a `PUSH_APPROVAL`. The description gives the branch, the commit list, the test results, and what changed in plain words. Wait.
3. **APPROVED:** `git push -u origin <branchName>`. Then, if the GitHub CLI is installed and logged in, open a pull request with it (`gh pr create --base <default branch> --head <branchName> --title ... --body ...`) and keep its URL. If it isn't available, skip this: AIDMP shows an "Open pull request" link for the branch.
4. **REJECTED:** don't push. Read `response`, adjust the work if asked, and raise a new `PUSH_APPROVAL`, or stop.
5. If you opened a pull request, report it with `aidmp_report_git` (type `PULL_REQUEST`, the number from the URL, status `OPEN`).

Call `aidmp_complete_job` with status `COMPLETED`, a summary (what changed, tests run, anything left over), and `prUrl` when you opened a pull request. If the user declined the push or you couldn't finish, use `COMPLETED` only if the work is done and left on the branch. Otherwise use `FAILED` and say why.
