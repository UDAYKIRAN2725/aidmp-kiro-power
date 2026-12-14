---
name: aidmp-setup
description: Install and start AIDMP (the project management dashboard) locally in Docker and confirm Kiro can reach it.
---

# Set up AIDMP

## Step 1: Start AIDMP
Call `aidmp_status`.
- **ready:** skip to step 3.
- **anything else:** call `aidmp_setup`. Pass `apiPort` and `webPort` only if the user asked for specific ports or the defaults are taken.

`aidmp_setup` checks that Git and Docker are available, clones AIDMP into `~/.aidmp/app` the first time, generates a private agent token, and starts the stack in the background.

If it reports a problem, tell the user exactly what to fix and stop. Common cases:
- **Docker isn't running:** ask the user to start Docker Desktop.
- **Port in use:** offer to retry with other ports, for example `apiPort: 4100, webPort: 8090`.

## Step 2: Wait until it's ready
Call `aidmp_status` repeatedly until it returns **ready**. Tell the user that the first build takes a few minutes.
- **starting:** wait, then check again. Mention progress from `log` occasionally, not on every call.
- **failed:** show the user the last log lines, explain the likely cause, and stop.

## Step 3: Confirm
Tell the user that AIDMP is running and give them the UI address (`webUrl`, http://localhost:8080 by default).

If they haven't set up a project yet, ask them to do this in the UI:
1. Go to **Projects**, then **New project**.
2. Enter the name and description, and the **Git repository URL** of the project to build.
3. Attach the **SOW** (PDF or DOCX).

Then continue with the **aidmp-build** skill.
