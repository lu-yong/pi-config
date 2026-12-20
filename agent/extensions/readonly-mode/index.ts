/**
 * Read-only mode extension for pi.
 *
 * Single deep module owning state transitions, persistence, branch restoration,
 * prompt section lifecycle, legacy message cleanup, and block reasons.
 */

import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { classifyToolCall, FILE_MUTATION_TOOLS } from '../command-policy/policy.ts';

interface StateEntry {
  type: string;
  customType?: string;
  data?: unknown;
}

const READONLY_FLAG = 'readonly';
const READONLY_COMMAND = 'readonly';
const READONLY_SHORTCUT = 'ctrl+alt+r';
const STATE_ENTRY = 'readonly-mode';
/** System-prompt section tag for the read-only instructions. */
const SECTION_NAME = 'readonly-mode';
/** Legacy custom-message tag from pre-section sessions; cleaned from request context. */
const LEGACY_CONTEXT_ENTRY = 'readonly-mode-context';
const STATUS_KEY = 'readonly-mode';

// Which tools mutate files is the Read-only command policy's knowledge; this
// module only words the block. tool_call covers both direct and nested calls
// (e.g. through codemode).
const FILE_MUTATION_REASON =
  'Read-only mode: file modifications are not allowed. Use /readonly to exit read-only mode first.';

const READONLY_INSTRUCTIONS = `[READ-ONLY MODE ACTIVE]
You are in local read-only mode for exploration, planning, code review, and architecture analysis.

Enforced core-tool restrictions:
- File-mutating tools are blocked, including nested calls: ${FILE_MUTATION_TOOLS.join(', ')} (pi's built-in edit and write, plus the pi-hashline-edit-pro anchor tools).
- Bash commands are fail-closed. Approved read commands, tests, and static checks are allowed; installs, builds, publishing, arbitrary scripts, all redirection except stderr to /dev/null (2>/dev/null), background execution, and command substitution are blocked.
- Every segment of a pipeline or compound command is checked independently.
- Pi's built-in read, grep, find, and ls tools remain available.

Scope:
- MCP, skills, and other custom tools are outside this mode's enforcement scope and may modify external systems.
- This mode protects local files from the intercepted core tools; it is not a global no-side-effect sandbox.

Tests and static checks are allowed and may create their normal caches or temporary artifacts.
You may propose changes and show code snippets, but do not attempt local file changes through blocked core tools.`;

function isPersistedState(value: unknown): value is { readonlyMode: boolean } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'readonlyMode' in value &&
    typeof (value as { readonlyMode?: unknown }).readonlyMode === 'boolean'
  );
}

function findSavedState(entries: StateEntry[]): boolean | undefined {
  let saved: boolean | undefined;
  for (const entry of entries) {
    if (entry.type !== 'custom' || entry.customType !== STATE_ENTRY) continue;
    if (!isPersistedState(entry.data)) continue;
    saved = entry.data.readonlyMode;
  }
  return saved;
}

export default function readonlyMode(pi: ExtensionAPI): void {
  let enabled = false;
  /** Whether the next before_agent_start should emit or clear the section. */
  let sectionActive = false;
  let flagOverrideActive = false;

  const setStatus = (ctx?: ExtensionContext) => {
    ctx?.ui.setStatus(STATUS_KEY, enabled ? '🛡️ readonly' : undefined);
  };

  const toggleReadonly = (ctx: ExtensionContext, prompt?: string) => {
    // Toggling mid-run would desynchronize the prompt section from tool
    // enforcement until the next run's before_agent_start: the section is
    // contributed per-run, so a disable during a run leaves this run's
    // model believing read-only while tools are already unblocked (or the
    // reverse). Require an idle agent for toggles.
    if (ctx.isIdle() === false) {
      ctx.ui.notify(
        'Read-only mode can only be toggled while the agent is idle; the prompt section is applied per run.',
        'warning',
      );
      return;
    }

    enabled = !enabled;
    if (!enabled) flagOverrideActive = false;

    setStatus(ctx);
    pi.appendEntry(STATE_ENTRY, { readonlyMode: enabled });
    ctx.ui.notify(
      enabled
        ? `Read-only mode ON - ${FILE_MUTATION_TOOLS.join('/')} blocked, bash restricted to approved commands`
        : 'Read-only mode OFF - full tool access restored',
      'info',
    );

    const trimmed = prompt?.trim();
    if (enabled && trimmed) {
      pi.sendUserMessage(trimmed);
    }
  };

  pi.registerFlag(READONLY_FLAG, {
    description: 'Start in read-only mode (exploration, planning, code review)',
    type: 'boolean',
    default: false,
  });

  pi.registerCommand(READONLY_COMMAND, {
    description: 'Toggle read-only mode',
    handler: async (args, ctx) => {
      toggleReadonly(ctx, args);
    },
  });

  pi.registerShortcut(READONLY_SHORTCUT, {
    description: 'Toggle read-only mode',
    handler: async (ctx) => {
      toggleReadonly(ctx);
    },
  });

  pi.on('tool_call', async (event) => {
    if (!enabled) return undefined;

    const verdict = classifyToolCall(event.toolName, event.input);
    if (verdict.kind === 'read-only') return undefined;
    if (verdict.kind === 'file-mutation') {
      return { block: true, reason: FILE_MUTATION_REASON };
    }

    const shownCommand = verdict.command ?? '<invalid bash input>';
    return {
      block: true,
      reason: `Read-only mode: command blocked. Only approved read-only, test, and static-check commands are allowed.\nCommand: ${shownCommand}\nUse /readonly to exit read-only mode first.`,
    };
  });

  // The read-only instructions ride the structured system prompt: the section
  // is contributed while enabled and removed (null) while disabled. Pi diffs
  // sections against the transcript, so the instructions persist once as a
  // system-message patch instead of a per-run custom message copy.
  pi.on('before_agent_start', async (event) => {
    let content: string | null | undefined;
    if (enabled) {
      sectionActive = true;
      content = READONLY_INSTRUCTIONS;
    } else if (sectionActive) {
      // Disabled since the section was contributed (or after switching to a
      // disabled branch): remove it once. Pi's section diff only emits a patch
      // when the section actually exists in the replayed prompt.
      sectionActive = false;
      content = null;
    }

    if (content !== undefined) {
      // Pi declares a section as a string, but removal is expressed with null
      // (a falsy section is skipped when the prompt is built), so the write
      // goes through a widened view of the same record.
      const sections: Record<string, string | null> = event.systemPromptOptions.sections;
      sections[SECTION_NAME] = content;
    }
    return undefined;
  });

  // Legacy cleanup for pre-section sessions: remove stale instruction
  // messages from the request context once the mode is off. Runs on every
  // request while such messages exist; new sessions never enter this path.
  pi.on('context', async (event) => {
    if (enabled) return undefined;
    const isLegacy = (message: (typeof event.messages)[number]) =>
      (message as { customType?: unknown }).customType === LEGACY_CONTEXT_ENTRY;
    if (!event.messages.some(isLegacy)) return undefined;
    return {
      messages: event.messages.filter((message) => !isLegacy(message)),
    };
  });

  pi.on('session_start', async (_event, ctx) => {
    const saved = findSavedState(ctx.sessionManager.getBranch() as StateEntry[]);
    const readonlyFlag = pi.getFlag(READONLY_FLAG) === true;
    flagOverrideActive = readonlyFlag;
    enabled = readonlyFlag || saved || false;
    // Fresh sessions with no saved state stay false (no spurious null patch);
    // restored disabled sessions clear any stale section once.
    sectionActive = enabled || saved !== undefined;

    setStatus(ctx);
    if (readonlyFlag && saved !== true) {
      pi.appendEntry(STATE_ENTRY, { readonlyMode: true });
    }
  });

  pi.on('session_tree', async (_event, ctx) => {
    const saved = findSavedState(ctx.sessionManager.getBranch() as StateEntry[]);
    enabled = flagOverrideActive || saved || false;
    // After a branch switch the replayed prompt may still carry the section
    // from the previous branch; force the next before_agent_start to either
    // re-contribute it (enabled) or emit a one-time null removal patch (disabled).
    sectionActive = true;
    setStatus(ctx);
  });
}
