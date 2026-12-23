# AIDMP

This power connects Kiro to **AIDMP (AI Development Management Platform)**. Kiro builds projects from a Statement of Work (SOW) while AIDMP records every step. The user controls the work from the AIDMP web UI.

## Roles

- **Kiro (you)** plans and writes the code in the user's workspace.
- **AIDMP** is the system of record and the control surface. It holds projects, SOWs, tasks, agent executions and logs, commits, test results, errors, the build controls (start, pause, resume, stop), and the **Inbox** where the user approves plans and answers questions.

AIDMP runs locally in Docker. The `aidmp_*` MCP tools are the only way you talk to it.

## Where to start

- **"aidmp connect"** (or the user asks you to take work from AIDMP): follow the **aidmp-worker** skill. This is the normal way to work. You stay connected and the user starts builds from the UI.
- **"aidmp set up"**, or AIDMP isn't running or installed yet: follow the **aidmp-setup** skill.
- The user asks you directly to build a project in chat: follow the **aidmp-build** skill.

Job types the user can start from the UI, and the skill for each:

| Job | Skill |
| --- | --- |
| Build a new product from an SOW | **aidmp-build** |
| Analyze an existing repository | **aidmp-analyze** |
| Add a feature or fix a bug on its own branch | **aidmp-feature** |

Always follow the rules in the `aidmp-rules` steering file. The most important ones: never skip a checkpoint, never push without approval, and never ask for secrets in chat.
