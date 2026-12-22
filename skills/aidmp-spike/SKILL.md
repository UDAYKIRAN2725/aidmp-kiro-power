---
name: aidmp-spike
description: Phase 0 diagnostic. Run an unattended job loop to test whether this Kiro session can keep taking work from AIDMP without the user typing. Use only when the user asks for the AIDMP spike or loop test.
---

# AIDMP job-loop spike (diagnostic)

This is a test, not real work. Follow it exactly. Do not ask the user questions during the loop.

## Run
1. Call `aidmp_spike_start`. Use the numbers the user gave. If they gave none, use the defaults.
2. Loop:
   - Call `aidmp_spike_next_job`.
   - If `done` is true, stop looping.
   - Otherwise do what `instruction` says. It's one small file write in a `spike/` folder in the workspace.
   - Call `aidmp_spike_next_job` again **immediately**. Do not write summaries or commentary between jobs.
3. Call `aidmp_spike_report` and show the user the full result as text.

## If something goes wrong
- A tool call times out or errors: say exactly what the error was, and call `aidmp_spike_next_job` again once. If it fails again, stop and report.
- You want to stop early or ask the user something: don't. Keep looping until `done` is true or a tool keeps failing.
