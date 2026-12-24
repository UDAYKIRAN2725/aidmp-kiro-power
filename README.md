# AIDMP power for Kiro

Build a whole project from a **Statement of Work** with Kiro, while **[AIDMP](https://github.com/UDAYKIRAN2725/AIDMP)** (AI Development Management Platform) tracks every step and lets you steer from a dashboard.

```
You: "@aidmp build the project"
 └─ Kiro starts AIDMP in Docker and connects to it
 └─ reads your SOW → proposes a task plan → waits for your approval in the AIDMP Inbox
 └─ builds task by task: code → review → tests → commit, reporting everything live
 └─ stops and asks you in the Inbox for decisions, credentials, repeated failures and before any push
```

## Requirements

- Kiro IDE
- Docker Desktop (running)
- Git
- Node.js 20.16 or newer, which provides `npx`

## Install

1. In Kiro, open the **Powers** panel and choose **Add Custom Power**.
2. Choose **Import power from GitHub** and enter `https://github.com/UDAYKIRAN2725/aidmp-kiro-power`.

## Use

1. In Kiro, type **"@aidmp set up"**. Kiro clones AIDMP into `~/.aidmp/app` and starts it in Docker. The first build takes a few minutes. Then open the UI at http://localhost:8080.
2. In the AIDMP UI, go to **Projects**, then **New project**. Enter a name, the **Git repository URL** of the project to build, and attach the **SOW** (PDF or DOCX).
3. Open an empty folder in Kiro, the workspace where the code will live, start a chat, and type **"aidmp connect"**. Kiro connects to AIDMP and waits for work. If Kiro asks to approve an `aidmp_` tool, choose **Trust** so the loop isn't interrupted. Keep this chat open.
4. In the AIDMP UI, open the project and click **Start build**. Kiro picks it up, plans from the SOW, and asks you to approve the plan in the **Inbox**.
5. Control the build from the project page: **Pause**, **Resume** or **Stop** at any time. Kiro obeys at its next checkpoint.
6. Watch progress on the dashboard and answer requests in the **Inbox**:

| Request | What you do |
| --- | --- |
| Plan approval | Edit the proposed tasks (rename, reorder, remove, add, change dependencies), then approve. AIDMP creates exactly the tasks you approved. Or reject with feedback. |
| Decision | Pick an option, or give instructions |
| Question | Type an answer |
| Access request | Add the named keys to the project's `.env`, then click **Done**. Never paste secrets into AIDMP. |
| Push approval | Approve before Kiro pushes to your repository |

Kiro waits at each request until you respond.

## Steering Kiro from the AIDMP UI

While Kiro works, you control it from the project page, with no typing in Kiro:

- **Pause, Resume, Stop:** Kiro obeys at its next checkpoint, which is between tasks.
- **Message the agent:** write a note under **Agent work**, or on a single task. Kiro reads it at its next checkpoint and acknowledges it. A note shows "received" once Kiro has it. Notes wait while a job is paused.
- **Retry and Skip:** on a failed task, click **Retry** to put it back in the queue (write a note first to say what changed), or **Skip** to drop it. Skipped tasks don't count towards progress.
- **Settings:** the **Settings** button under **Agent work** sets how Kiro works on this project:
  - *Autonomy:* **Cautious** also asks you to check each finished task. **Standard** asks for the plan, real ambiguity, repeated failures, credentials and pushes. **Hands-off** decides minor choices itself, and still asks for the plan, credentials, destructive actions and pushes.
  - *Fix attempts* before Kiro asks you (1 to 5).
  - *Branch prefixes* for features and bug fixes, and an optional *base branch*.
  - *Guidelines:* standing instructions Kiro follows on every job, for example "use pnpm" or "never touch /legacy".

  Kiro picks up changed settings at its next checkpoint. Pushing to your repository always needs your approval, whatever the settings say.

## When something goes wrong

- **Kiro or the chat is closed, or the computer sleeps.** The plugin pings AIDMP every 30 seconds on its own. If those pings stop for about 3 minutes, AIDMP takes the job back and puts it in the queue. The next session that connects (**aidmp connect**) continues it. It is told what happened, and it checks the branch for partial work instead of starting over. Tasks that were half-done go back to To Do.
- **It keeps happening.** After 3 lost sessions on the same job, AIDMP fails the job and tells you in the notifications, instead of retrying forever.
- **AIDMP restarts** (for example Docker restarts). The tools retry for about 30 seconds, so Kiro usually doesn't notice.
- **A job runs too long.** Set a run-time limit in **Settings** under **Agent work**. When it is reached the job pauses, and you decide whether it goes on.
- **One Kiro folder, one project.** By default a session takes whatever job is queued first. To keep a session to one project, tell Kiro: "aidmp connect, and only take jobs for the project <name>"; it then passes the project to the queue.

## Working on an existing codebase

Use this to add features and fix bugs in a repository that already exists.

1. In the AIDMP UI, create a project and choose **Existing codebase**. Enter the Git repository URL.
2. In Kiro, open the folder for the code and type **"aidmp connect"** (same as above).
3. On the project page, under **Agent work**, click **Analyze repo**. Kiro reads the code and saves a **project profile**: stack, structure, conventions, and how to build and test. Correct the profile in the UI if anything is wrong.
4. Click **New feature** or **Report bug**, and give a title and a description. Each one gets its own branch, for example `feature/export-to-csv-1a2b3c`.
5. Kiro writes an **impact analysis and a plan** and waits for your approval in the **Inbox**. You can edit the plan before you approve.
6. Kiro implements the tasks, runs the project's tests, and then asks for **push approval**. After you approve, it pushes the branch. The project page shows an **Open pull request** link, or the pull request itself when Kiro opened one with the GitHub CLI.

Only one job runs per project at a time. Queue the next one when the current job finishes.

## What's inside

| Path | Purpose |
| --- | --- |
| `plugin.json` | Power manifest and activation keywords (Agent Plugins format) |
| `mcp.json` | Runs the AIDMP MCP server with `npx` from this repository |
| `server/` | MCP server (Node.js, stdio) with the `aidmp_*` tools |
| `skills/aidmp-setup` | Install, start and connect to AIDMP |
| `skills/aidmp-worker` | Connect to AIDMP and take work started, paused and stopped from the UI |
| `skills/aidmp-analyze` | Read an existing repository and save a project profile |
| `skills/aidmp-feature` | Add a feature or fix a bug on its own branch: impact analysis, plan, tests, ask before pushing |
| `skills/aidmp-build` | The SOW-to-delivery workflow with checkpoints |
| `dev.kiro/INSTRUCTIONS.md` | Power overview for Kiro |
| `dev.kiro/steering/aidmp-rules.md` | Standing rules: status reporting, checkpoints, secrets, git |

### MCP tools

- **Environment:** `aidmp_setup`, `aidmp_status`, `aidmp_stop`
- **Projects:** `aidmp_list_projects`, `aidmp_get_project_context`, `aidmp_read_sow`, `aidmp_update_project`
- **Steering from the UI:** `aidmp_add_note`, `aidmp_get_notes`
- **Existing codebases:** `aidmp_save_profile`
- **Worker mode (jobs from the UI):** `aidmp_connect`, `aidmp_next_job`, `aidmp_job_checkpoint`, `aidmp_complete_job`
- **Agents:** `aidmp_register_agent`, `aidmp_start_execution`, `aidmp_log`, `aidmp_finish_execution`
- **Tasks:** `aidmp_create_tasks`, `aidmp_update_task`
- **Checkpoints:** `aidmp_request_approval`, `aidmp_wait_for_approval`
- **Reporting:** `aidmp_report_git`, `aidmp_report_tests`, `aidmp_report_error`, `aidmp_add_activity`

## Configuration

`aidmp_setup` stores its settings in `~/.aidmp/config.json`: ports, a generated agent API token, and the database password. Advanced overrides are environment variables on the MCP server:

| Variable | Default |
| --- | --- |
| `AIDMP_HOME` | `~/.aidmp` |
| `AIDMP_REPO_URL` | `https://github.com/UDAYKIRAN2725/AIDMP.git` |
| `AIDMP_REPO_REF` | `main` |
| `AIDMP_APP_DIR` | `~/.aidmp/app` |
| `AIDMP_API_URL` | `http://localhost:<apiPort>/api` |
| `AIDMP_TOKEN` | the token from `config.json` |

To use other ports, ask Kiro, for example: "@aidmp set up on API port 4100 and UI port 8090".

## Development

```bash
npm install
# With an AIDMP API running locally:
AIDMP_API_URL=http://localhost:4000/api npm run test:e2e
```

The end-to-end test starts the MCP server with a real MCP client and runs a mini build flow. It plays the human's Inbox responses through the REST API.
