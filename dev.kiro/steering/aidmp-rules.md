# AIDMP working rules

These rules apply whenever you work on a project tracked in AIDMP.

## Keep the dashboard truthful
- Update the task status at every transition: TODO → IN_PROGRESS → IN_REVIEW → TESTING → DONE, or FAILED.
- Wrap each unit of work in an execution: `aidmp_start_execution`, then `aidmp_log` for milestones, then `aidmp_finish_execution`.
- Report every commit with `aidmp_report_git`, every test run with `aidmp_report_tests`, and every real failure with `aidmp_report_error`.
- Keep log lines short and factual: what you did, what you found, what's next. Never log secrets, tokens or full `.env` contents.

## The user controls the job
When you are working on an AIDMP job, call `aidmp_job_checkpoint` before each task and before raising an approval. The user can pause or stop the job from the UI at any time. Obey `paused` (wait) and `stop` (wrap up, then `aidmp_complete_job` with CANCELLED).

The checkpoint also carries the project's `settings` and any `newNotes` the user wrote in the UI. Follow the settings (autonomy, retry limit, guidelines) and treat notes as instructions from the user: act on them and acknowledge each with `aidmp_add_note`. Settings never override the rules below: checkpoints for credentials, destructive actions and pushes stay mandatory.

## Human checkpoints are mandatory
Raise a request with `aidmp_request_approval`, tell the user in chat that it's waiting in the AIDMP Inbox (give the UI URL), then call `aidmp_wait_for_approval` repeatedly until it's no longer PENDING. Don't do the gated work while you wait.

| Situation | Type |
| --- | --- |
| A task plan was created from the SOW, or the plan changes materially | `PLAN_APPROVAL` |
| An architecture or technology choice the SOW doesn't decide | `DECISION` (with options) |
| A requirement is ambiguous or contradictory | `QUESTION` |
| A task fails after 2 fix attempts | `DECISION`: retry another way, skip, or stop |
| Destructive or irreversible actions (deleting data or files, rewriting history, schema drops) | `DECISION` |
| Credentials, API keys, accounts or paid services are needed | `ACCESS_REQUEST` |
| Before any `git push`, merge, or opening a pull request | `PUSH_APPROVAL` |

- **REJECTED:** don't proceed with that action. Read `response` for guidance, adapt, and ask again if needed.
- **ANSWERED:** follow `choice` and `response`.
- **CANCELLED:** treat it as "don't proceed" and ask the user in chat.

## Secrets
- Never ask the user to type a secret into chat or the Inbox. Use `ACCESS_REQUEST` and ask them to add it to the project's `.env` file, which must be gitignored.
- Never commit `.env` files or credentials.

## Git
- Commit locally after each completed task, with clear messages that reference the task number, for example `feat(#12): add login API`.
- Never push without an APPROVED `PUSH_APPROVAL`.
