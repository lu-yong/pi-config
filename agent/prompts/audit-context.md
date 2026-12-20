---
description: Audit agent-facing text, enforce rules in code/tests, and prune via blinded ablation eval
argument-hint: "[scope, task hints, judge model, or prune threshold]"
---

Audit all unstructured agent-facing text in the current repository (`AGENTS.md`, `AGENTS.MD`, `AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.MD`, `.pi/SYSTEM.md`, `.pi/APPEND_SYSTEM.md`, `.agents/skills/`, skills, `.cursor/rules`, `.cursorrules`, prompt templates, and architecture/spec markdown docs that agents consume), replace every mechanically enforceable claim with executable code, types, lints, or tests, and prove empirically which remaining text earns its context window.

## Preconditions

- Check `git status`. Keep the user's pre-existing branch and any unrelated dirty changes intact; do not discard user work. Perform Phase 2 edits and ablation condition commits on disposable branches or detached `git worktree` checkouts outside the repo tree (e.g., `/tmp/audit-context-<run>/`) and remove all temporary worktrees/branches when finished.
- Verify a distinct judge model is available via `pi --list-models` and ready via `pi auth check --model <judge-model>` before starting Phase 3 (unless overridden in Scope & Overrides). If only one ready model is available, stop and ask the user how to proceed before running the ablation.

## Phase 1 — Inventory

Discover every unstructured agent-facing doc, rule, prompt, and skill file in scope. Record exact byte size (`wc -c`) for every file, extract every normative claim/instruction, and classify each claim into one of three buckets:

1. **Restates code or types** → **delete**.
2. **Mechanically enforceable** → **convert** into a linter rule, compiler/type check, typed API, CI check, or test, then delete the prose.
3. **Irreducible judgment call** → **candidate to keep**, only if concise and proven by Phase 3.

**Done when**: Every agent-facing file in scope is listed with its exact byte size and every normative claim has an explicit bucket and target action.

## Phase 2 — Prune and Enforce

1. On a disposable baseline branch/commit (leaving unrelated dirty user work untouched), implement all bucket-2 rules as executable code, types, lints, CI checks, or tests **first**. Verify each new check goes **red** on a violation and **green** on compliant code, and verify the existing test/typecheck/lint suite stays green.
2. Commit this Phase-2 executable enforcement (code, types, lints, tests) as the shared baseline commit for Phase 3 so all ablation conditions run against identical executable checks.
3. Delete all bucket-1 prose (code/type restatements) and all bucket-2 prose now enforced mechanically, and shrink root instructions to only concise bucket-3 irreducible judgment calls.

**Done when**: The Phase-2 baseline commit is recorded, every bucket-2 rule has a verified executable check, dead prose is removed from the pruned candidate state, and all repo checks pass.

## Phase 3 — Blinded Ablation Eval

Before keeping any remaining instructions, docs, or skills, run a controlled ablation:

1. **Design & Pre-register (lock before the first run)**:
   - Pick **1–2 representative real tasks** from this repo with an **objective 0–10 point rubric** and **automated probe/stress tests**.
   - **Pre-register the prune rule** before running any replicate (using Scope & Overrides, comparing **B vs C** first and then **A vs the B/C winner**; require the larger text set's median to clear the threshold on **each** task — if tasks disagree, report both and do not auto-keep the larger set). Record the tasks, rubric, probe tests, models, thinking level, and prune rule up front.
2. **Prepare 3 clean commits built on the Phase-2 baseline that differ ONLY in the unstructured agent-facing text under test** (identical codebase and executable checks):
   - **A**: full pre-Phase-2 agent-facing instructions/skills (revert only audited text files from pre-Phase-2 onto the baseline)
   - **B**: domain-only instructions (the Phase-2 pruned candidate: bucket-3 irreducible judgment calls only)
   - **C**: minimal root instructions only (0 skills, 0 extra agent-facing docs/rules/templates; leave human-facing code/docs that are not auto-loaded untouched)
3. **Run 3 fresh isolated replicates per condition per task**:
   - Check out each replicate in a fresh isolated `git worktree` under `/tmp/...` (outside the repo hierarchy so no parent `AGENTS.md` leaks), and link/install identical untracked dependencies (`node_modules/`, `.venv/`, build caches) so probe failures reflect only the text under test.
   - Check `<agentDir>` (default `~/.pi/agent/`) for global `AGENTS.override.md`, `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md`, `CLAUDE.MD`, `SYSTEM.md`, or `APPEND_SYSTEM.md`; if any exist, isolate with a clean `--agent-dir` (auth/models only) or record them as shared confounders.
   - Run headless Pi with identical `--model`, `--thinking`, and task prompt across A/B/C, capturing the full JSONL event stream:
     - `pi --mode json --no-session --no-extensions --no-mcp --no-skills [--skill <repo-skill-path> ...] --model <eval-model> --thinking <level> -- "<task prompt>"`
     - Pass `--no-skills` on all runs and load only the condition's in-repo skills via explicit `--skill` for A/B (none for C) so global skills never contaminate results. Pass `--approve` only when the condition intentionally tests trust-gated project resources (`.pi/SYSTEM.md`, `.pi/APPEND_SYSTEM.md`, `.pi/skills/`, `.agents/skills/`, `.pi/settings.json`); otherwise pass `--no-approve`.
     - If a replicate errors, times out, or ends with `agent_settled.aborted === true`, record the failure, invalidate the run, and re-run it cleanly in a fresh worktree.
4. **Audit transcripts for leaks**:
   - Parse each replicate's JSONL stdout by splitting on LF only (not Node `readline`) and inspect `tool_execution_start` events (`read`, `bash`, `grep`, `find`, `ls`, `codemode`, etc.) to record **which docs/skills were actually opened** versus merely sitting in the system prompt or skill catalog.
   - Flag any cross-condition leaks (global skills/extensions, parent or global context/system files, git history/other branches, or stale worktree files). Re-run or invalidate contaminated replicates.
5. **Blinded grading**:
   - For each replicate, export only the `git diff` plus built artifacts / automated probe-test outputs. Strip branch names, commit SHAs, worktree paths, condition labels, and assistant notes/explanations.
   - Assign randomized opaque IDs (`run-01`..`run-0N`) and store the unblinding map separately until all grading finishes.
   - Run identical automated probe/stress tests on every replicate, then grade every blinded bundle using a **separate judge model** (e.g., `pi -p --no-session --no-tools --no-extensions --no-mcp --no-skills --no-context-files --no-approve --system-prompt "Grade strictly against the rubric." --model <judge-model>`) given only the task spec, rubric, blinded diff, and probe-test outputs.

**Done when**: All replicates have completed cleanly, passed transcript leak audit, and received both automated probe results and blinded judge scores before unblinding.

## Phase 4 — Report, Final Prune, and Harden

Unblind the results and deliver:

1. **Scorecard**:
   - Inventory table (file paths, byte sizes before vs after, claims converted vs deleted vs tested).
   - Per-task, per-condition scores (all 3 replicates + median) and probe-test pass rates against the pre-registered prune rule.
   - Transcript leak audit: every doc/skill that was **never opened** in any replicate, plus any leak findings and invalidated/retried runs.
   - Concrete examples where extra text **helped** or **hurt**.
2. **Apply the pre-registered prune rule**:
   - Delete every doc, rule, and skill that fails the pre-registered threshold on the target branch (keeping the Phase-2 executable enforcement).
   - Clean up all temporary worktrees/branches and scratch eval artifacts.
3. **Harden recurring failures into code**:
   - Convert any recurring failure mode observed across replicates into tests, types, or lints rather than adding new prose. Re-run the full verification suite.

**Done when**: The scorecard is delivered, failing text is removed from the target branch, temporary worktrees/branches and scratch artifacts are deleted, recurring failure modes are enforced in code/tests, and the full verification suite passes.

## Scope & Overrides

${@:-Full current repository; run all 4 phases with default settings (3 replicates per condition, 0-10 rubric per task, drop the larger text set unless its median beats the smaller set by >= 2 points on every task).}
