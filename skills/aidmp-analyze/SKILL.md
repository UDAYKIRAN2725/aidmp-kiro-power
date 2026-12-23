---
name: aidmp-analyze
description: Analyse an existing repository and save a project profile in AIDMP (stack, structure, conventions, build and test commands). Use for ANALYZE_REPO jobs, or when a feature or bugfix job finds no profile.
---

# Analyse an existing repository

You are learning a codebase so later features and bug fixes fit it. **Do not change any code.**

Follow the `aidmp-rules` steering. If this runs as a job (aidmp-worker skill), call `aidmp_job_checkpoint` first and obey it.

## Step 1: Get the code
Call `aidmp_get_project_context` and note `project.gitRepoUrl` and any `instructions` the user gave.
- **Workspace is empty:** `git clone <gitRepoUrl> .`
- **Workspace already contains this repository:** run `git fetch` and stay on the current branch. Never discard local changes.
- **Workspace contains something else:** raise a `QUESTION` asking where to put the code, and wait.

If the repository is private and cloning fails for authentication, raise an `ACCESS_REQUEST` that says which credential is needed, and wait. Never ask for a token in chat.

## Step 2: Record the work
Use the Kiro Planner agent (`aidmp_register_agent`) and `aidmp_start_execution`. Log milestones with `aidmp_log`.

## Step 3: Read the project
Cover these areas and note the evidence, such as file names, for what you conclude:
1. **Purpose.** README, docs, package or build files.
2. **Tech stack.** Languages, frameworks, database, key libraries, runtime versions.
3. **Structure.** Top-level folders, entry points, where the main modules live, how they depend on each other.
4. **Conventions.** Code style and linting, naming, error handling, how tests are written and where they live, commit and branch conventions.
5. **Commands.** How to install, build, run and test. Prefer scripts in `package.json`, a Makefile or CI files. **Run the test command once** to see whether it works, and note any failures that exist before your changes.
6. **Default branch.** From `git remote show origin` or the current branch.
7. **Risks.** Missing tests, outdated dependencies, fragile areas. Keep this to the points that matter for adding features.

If `instructions` name an area of focus, go deeper there.

## Step 4: Save the profile
Call `aidmp_save_profile` with:
- `summary`: what the project is, in 3 to 6 sentences;
- `techStack`, `structure`, `conventions`: concise, factual text;
- `buildCommand`, `testCommand`, `runCommand`, `defaultBranch`.

Only state what you verified. Write "unknown" for anything you couldn't confirm. The user can correct the profile in AIDMP.

## Step 5: Finish
Finish the execution, then call `aidmp_complete_job` with status `COMPLETED` and a summary that includes anything the user should know, such as tests that already fail or a missing test command.
