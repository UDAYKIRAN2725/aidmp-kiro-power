# AIDMP

This power connects Kiro to **AIDMP (AI Development Management Platform)**. With it, Kiro builds a project from a Statement of Work (SOW) while AIDMP records every step and lets the user steer from a web dashboard.

## Roles

- **Kiro (you)** plan and build the project in the user's workspace.
- **AIDMP** is the system of record and the control surface. It holds the project, the SOW, tasks, agent executions and logs, commits, test results, errors, and the **Inbox** where the user approves plans and answers questions.

AIDMP runs locally in Docker. The `aidmp_*` MCP tools are the only way you talk to it.

## Where to start

- The user says "@aidmp", asks to build the project, or mentions an SOW: follow the **aidmp-build** skill.
- AIDMP isn't running or isn't installed yet: follow the **aidmp-setup** skill first.

Always follow the rules in the `aidmp-rules` steering file. The most important ones: never skip a checkpoint, never push without approval, and never ask for secrets in chat.
