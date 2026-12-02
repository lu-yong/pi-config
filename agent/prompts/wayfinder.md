---
name: wayfinder
description: Thin shortcut into the Personal Wayfinder skill. Quick commands only — methodology lives in the wayfinder skill.
argument-hint: "[init|chart <topic>|work|status|ui|handoff [Map title]|help] or free text for smart entry"
---

You are invoking the **Personal Wayfinder** local skill.

This prompt is a **thin shortcut only**. Do **not** invent a second methodology here. Load and follow:

- skill: `wayfinder`
- convention: `wayfinder/TASKMD-CONVENTION.md` (or the skill's sibling convention file)

## Hard rules from the skill

- taskmd is an explicit prerequisite; no silent fallback tracker
- Plan, don't do
- One Active Map; one Current Ticket focus
- Parent = membership; dependency = ordering
- Refer by name, not bare ids
- Tickets are Wayfinder decision units, not Planning Files Runtime tasks
- Workspace: ALWAYS `<current session $PWD>/.pi/wayfinder/tickets/` (same base directory as `.pi/planning/` so `/wayfinder handoff` works)
- NEVER create `.pi/wayfinder/` in a parent directory, a subdirectory, or `~/.pi/wayfinder/`
- NEVER run `taskmd init`; ALWAYS pass `-d "$PWD/.pi/wayfinder/tickets"` (with `--worktree-scope isolated` when supported)

## Command routing for $@

Parse the user arguments (`$@`) as follows:

### no args / free text (smart entry)
1. Check taskmd availability
2. Inspect local Wayfinder state
3. Route:
   - missing taskmd → stop and ask install path (user install or explicit agent install authorization)
   - multiple Active Maps → stop and require cleanup
   - no workspace / no Active Map → enter Chart path (if free text present, treat it as chart topic seed; otherwise ask for topic)
   - Active Map + Current Ticket → continue Work on that Ticket
   - Active Map + no Current Ticket → Work from Frontier (user-named Ticket wins if present)

### `init`
- check taskmd
- create `"$PWD/.pi/wayfinder/"` and `"$PWD/.pi/wayfinder/tickets/"` if needed (never `cd` to another directory)
- do **not** create a Map

### `chart <topic...>`
- if no topic after `chart`, clarify first; do not invent Destination
- short clarification gate
- then create/update Active Map and initial Tickets under `"$PWD/.pi/wayfinder/tickets"` per skill (without changing the base directory)

### `work [ticket-name-or-hint...]`
- advance exactly one Current Ticket
- if ticket hint provided, that choice wins over automatic Frontier selection

### `status`
- report state only
- no mutations

### `ui`
- ensure workspace exists (or explain that init/chart is required)
- follow the `Open Web UI` procedure in `TASKMD-CONVENTION.md`: use a dedicated Herdr terminal pane with cwd preserved and no focus change, not a Pi subagent
- if Herdr is unavailable, provide the foreground command for the user's terminal instead of silently starting a background job
- report the actual startup/readiness evidence, URL (default `http://localhost:8080`), pane ID, and how to stop it; command submission alone does not prove the server is ready
- agent keeps using CLI for mutations

### `handoff [full Map title]`
- planning-files-runtime handles this input before template expansion. If it reaches this template, report that the runtime must be loaded and the command entered in Pi after `/reload`.
- Leave both workspaces untouched in this fallback.

### `help`
- print the command surface and one-paragraph when-to-use guidance
- do not start work unless user continues

## After routing

Execute the chosen path using the wayfinder skill methodology and taskmd convention.

User arguments: $@
