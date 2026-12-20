import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createExtensionRuntime,
  ExtensionRunner,
  SessionManager,
  type ToolCallEvent,
} from '@earendil-works/pi-coding-agent';
import readonlyMode from './index.ts';

test('Pi adapter registers the public controls and lifecycle hooks', () => {
  const events = new Map<string, (...args: any[]) => unknown>();
  const commands = new Map<string, { handler: (...args: any[]) => unknown }>();
  const shortcuts = new Map<string, { handler: (...args: any[]) => unknown }>();
  const flags = new Map<string, unknown>();

  const pi = {
    on: (name: string, handler: (...args: any[]) => unknown) => events.set(name, handler),
    registerCommand: (name: string, command: { handler: (...args: any[]) => unknown }) =>
      commands.set(name, command),
    registerShortcut: (name: string, shortcut: { handler: (...args: any[]) => unknown }) =>
      shortcuts.set(name, shortcut),
    registerFlag: (name: string, flag: unknown) => flags.set(name, flag),
    appendEntry: () => undefined,
    getFlag: () => false,
    sendUserMessage: () => undefined,
  };

  readonlyMode(pi as never);

  assert.deepEqual([...flags.keys()], ['readonly']);
  assert.deepEqual([...commands.keys()], ['readonly']);
  assert.deepEqual([...shortcuts.keys()], ['ctrl+alt+r']);
  assert.deepEqual([...events.keys()], [
    'tool_call',
    'before_agent_start',
    'context',
    'session_start',
    'session_tree',
  ]);
});

test('Pi adapter restores state from the active branch only', async () => {
  const events = new Map<string, (...args: any[]) => unknown>();
  const statuses: Array<string | undefined> = [];
  const state = (readonlyMode: boolean) => ({
    type: 'custom',
    customType: 'readonly-mode',
    data: { readonlyMode },
  });

  const pi = {
    on: (name: string, handler: (...args: any[]) => unknown) => events.set(name, handler),
    registerCommand: () => undefined,
    registerShortcut: () => undefined,
    registerFlag: () => undefined,
    appendEntry: () => undefined,
    getFlag: () => false,
    sendUserMessage: () => undefined,
  };
  const ctx = {
    isIdle: () => true,
    ui: {
      setStatus: (_key: string, text: string | undefined) => statuses.push(text),
      notify: () => undefined,
    },
    sessionManager: {
      getEntries: () => [state(false), state(true)],
      getBranch: () => [state(false)],
    },
  };

  readonlyMode(pi as never);
  await events.get('session_start')?.({}, ctx);

  assert.deepEqual(statuses, [undefined]);
});

test('Pi adapter honors --readonly on session_start and persists it once', async () => {
  const events = new Map<string, (...args: any[]) => unknown>();
  const statuses: Array<string | undefined> = [];
  const persisted: Array<[string, unknown]> = [];
  const state = (readonlyMode: boolean) => ({
    type: 'custom',
    customType: 'readonly-mode',
    data: { readonlyMode },
  });

  const pi = {
    on: (name: string, handler: (...args: any[]) => unknown) => events.set(name, handler),
    registerCommand: () => undefined,
    registerShortcut: () => undefined,
    registerFlag: () => undefined,
    appendEntry: (customType: string, data: unknown) => persisted.push([customType, data]),
    getFlag: () => true,
    sendUserMessage: () => undefined,
  };
  const ctx = {
    ui: {
      setStatus: (_key: string, text: string | undefined) => statuses.push(text),
      notify: () => undefined,
    },
    sessionManager: { getBranch: () => [state(false)] },
  };

  readonlyMode(pi as never);
  await events.get('session_start')?.({}, ctx);

  assert.deepEqual(statuses, ['🛡️ readonly']);
  assert.deepEqual(persisted, [['readonly-mode', { readonlyMode: true }]]);
});

test('Pi adapter honors latest valid branch state and ignores malformed entries', async () => {
  const events = new Map<string, (...args: any[]) => unknown>();
  const statuses: Array<string | undefined> = [];
  const state = (readonlyMode: boolean) => ({
    type: 'custom',
    customType: 'readonly-mode',
    data: { readonlyMode },
  });

  const pi = {
    on: (name: string, handler: (...args: any[]) => unknown) => events.set(name, handler),
    registerCommand: () => undefined,
    registerShortcut: () => undefined,
    registerFlag: () => undefined,
    appendEntry: () => undefined,
    getFlag: () => false,
    sendUserMessage: () => undefined,
  };
  const ctx = {
    ui: {
      setStatus: (_key: string, text: string | undefined) => statuses.push(text),
      notify: () => undefined,
    },
    sessionManager: {
      getBranch: () => [
        state(true),
        { type: 'custom', customType: 'readonly-mode', data: { readonlyMode: 'no' } },
        state(false),
        { type: 'custom', customType: 'other', data: { readonlyMode: true } },
      ],
    },
  };

  readonlyMode(pi as never);
  await events.get('session_start')?.({}, ctx);
  assert.deepEqual(statuses, [undefined]);
});

test('--readonly overrides saved false across session_tree until explicitly toggled off', async () => {
  const events = new Map<string, (...args: any[]) => unknown>();
  const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
  const statuses: Array<string | undefined> = [];
  const persisted: Array<[string, unknown]> = [];
  const state = (readonlyMode: boolean) => ({
    type: 'custom',
    customType: 'readonly-mode',
    data: { readonlyMode },
  });

  const pi = {
    on: (name: string, handler: (...args: any[]) => unknown) => events.set(name, handler),
    registerCommand: (name: string, command: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
      commands.set(name, command),
    registerShortcut: () => undefined,
    registerFlag: () => undefined,
    appendEntry: (customType: string, data: unknown) => persisted.push([customType, data]),
    getFlag: () => true,
    sendUserMessage: () => undefined,
  };
  const ctx = {
    isIdle: () => true,
    ui: {
      setStatus: (_key: string, text: string | undefined) => statuses.push(text),
      notify: () => undefined,
    },
    sessionManager: { getBranch: () => [state(false)] },
  };

  readonlyMode(pi as never);
  await events.get('session_start')?.({}, ctx);
  await events.get('session_tree')?.({}, ctx);
  assert.deepEqual(statuses, ['🛡️ readonly', '🛡️ readonly']);
  assert.deepEqual(persisted, [['readonly-mode', { readonlyMode: true }]]);

  await commands.get('readonly')!.handler('', ctx);
  await events.get('session_tree')?.({}, ctx);
  assert.deepEqual(statuses, ['🛡️ readonly', '🛡️ readonly', undefined, undefined]);
});

test('--readonly with a saved enabled state does not persist again', async () => {
  const events = new Map<string, (...args: any[]) => unknown>();
  const statuses: Array<string | undefined> = [];
  const persisted: Array<[string, unknown]> = [];
  const state = (readonlyMode: boolean) => ({
    type: 'custom',
    customType: 'readonly-mode',
    data: { readonlyMode },
  });

  const pi = {
    on: (name: string, handler: (...args: any[]) => unknown) => events.set(name, handler),
    registerCommand: () => undefined,
    registerShortcut: () => undefined,
    registerFlag: () => undefined,
    appendEntry: (customType: string, data: unknown) => persisted.push([customType, data]),
    getFlag: () => true,
    sendUserMessage: () => undefined,
  };
  const ctx = {
    ui: {
      setStatus: (_key: string, text: string | undefined) => statuses.push(text),
      notify: () => undefined,
    },
    sessionManager: { getBranch: () => [state(true)] },
  };

  readonlyMode(pi as never);
  await events.get('session_start')?.({}, ctx);

  assert.deepEqual(statuses, ['🛡️ readonly']);
  assert.deepEqual(persisted, []);
});

test('Pi adapter restores the switched-to branch state on session_tree and clears stale section', async () => {
  const events = new Map<string, (...args: any[]) => unknown>();
  const statuses: Array<string | undefined> = [];
  const state = (readonlyMode: boolean) => ({
    type: 'custom',
    customType: 'readonly-mode',
    data: { readonlyMode },
  });

  const pi = {
    on: (name: string, handler: (...args: any[]) => unknown) => events.set(name, handler),
    registerCommand: () => undefined,
    registerShortcut: () => undefined,
    registerFlag: () => undefined,
    appendEntry: () => undefined,
    getFlag: () => false,
    sendUserMessage: () => undefined,
  };
  let branch: unknown[] = [state(true)];
  const ctx = {
    ui: {
      setStatus: (_key: string, text: string | undefined) => statuses.push(text),
      notify: () => undefined,
    },
    sessionManager: { getBranch: () => branch },
  };

  readonlyMode(pi as never);
  const runBeforeAgentStart = async () => {
    const event = { systemPromptOptions: { sections: {} as Record<string, string | null> } };
    await events.get('before_agent_start')!(event, ctx);
    return event.systemPromptOptions.sections;
  };

  await events.get('session_tree')?.({}, ctx);
  assert.deepEqual(statuses, ['🛡️ readonly']);
  assert.match((await runBeforeAgentStart())['readonly-mode'] ?? '', /\[READ-ONLY MODE ACTIVE\]/);

  branch = [state(false)];
  await events.get('session_tree')?.({}, ctx);
  assert.deepEqual(statuses, ['🛡️ readonly', undefined]);
  assert.deepEqual(await runBeforeAgentStart(), { 'readonly-mode': null });
  assert.deepEqual(await runBeforeAgentStart(), {});
});

test('session_start on disabled branch clears stale section once, fresh session emits nothing', async () => {
  const state = (readonlyMode: boolean) => ({
    type: 'custom',
    customType: 'readonly-mode',
    data: { readonlyMode },
  });
  const makeHarness = (branch: unknown[]) => {
    const events = new Map<string, (...args: any[]) => unknown>();
    const pi = {
      on: (name: string, handler: (...args: any[]) => unknown) => events.set(name, handler),
      registerCommand: () => undefined,
      registerShortcut: () => undefined,
      registerFlag: () => undefined,
      appendEntry: () => undefined,
      getFlag: () => false,
      sendUserMessage: () => undefined,
    };
    const ctx = {
      ui: { setStatus: () => undefined, notify: () => undefined },
      sessionManager: { getBranch: () => branch },
    };
    readonlyMode(pi as never);
    return {
      start: () => events.get('session_start')?.({}, ctx),
      runBeforeAgentStart: async () => {
        const event = { systemPromptOptions: { sections: {} as Record<string, string | null> } };
        await events.get('before_agent_start')!(event, ctx);
        return event.systemPromptOptions.sections;
      },
    };
  };

  const fresh = makeHarness([]);
  await fresh.start();
  assert.deepEqual(await fresh.runBeforeAgentStart(), {});

  const restoredDisabled = makeHarness([state(false)]);
  await restoredDisabled.start();
  assert.deepEqual(await restoredDisabled.runBeforeAgentStart(), { 'readonly-mode': null });
  assert.deepEqual(await restoredDisabled.runBeforeAgentStart(), {});
});

test('Pi adapter applies toggle effects in order', async () => {
  const calls: unknown[] = [];
  let commandHandler: ((args: string, ctx: unknown) => Promise<void>) | undefined;

  const pi = {
    on: () => undefined,
    registerCommand: (_name: string, command: { handler: typeof commandHandler }) => {
      commandHandler = command.handler;
    },
    registerShortcut: () => undefined,
    registerFlag: () => undefined,
    appendEntry: (customType: string, data: unknown) => calls.push(['persist', customType, data]),
    getFlag: () => false,
    sendUserMessage: (content: string) => calls.push(['send-user-message', content]),
  };
  const ctx = {
    isIdle: () => true,
    ui: {
      setStatus: (key: string, text: string | undefined) => calls.push(['status', key, text]),
      notify: (message: string, level: string) => calls.push(['notify', message, level]),
    },
  };

  readonlyMode(pi as never);
  await commandHandler?.('review this', ctx);
  await commandHandler?.('ignored', ctx);

  assert.deepEqual(calls, [
    ['status', 'readonly-mode', '🛡️ readonly'],
    ['persist', 'readonly-mode', { readonlyMode: true }],
    [
      'notify',
      'Read-only mode ON - edit/write/replace/replace_match/insert/copy/move/undo_last_change blocked, bash restricted to approved commands',
      'info',
    ],
    ['send-user-message', 'review this'],
    ['status', 'readonly-mode', undefined],
    ['persist', 'readonly-mode', { readonlyMode: false }],
    ['notify', 'Read-only mode OFF - full tool access restored', 'info'],
  ]);
});

test('Pi adapter contributes the readonly section per run and removes it with a null patch', async () => {
  const events = new Map<string, (...args: any[]) => unknown>();
  const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
  const pi = {
    on: (name: string, handler: (...args: any[]) => unknown) => events.set(name, handler),
    registerCommand: (name: string, command: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
      commands.set(name, command),
    registerShortcut: () => undefined,
    registerFlag: () => undefined,
    appendEntry: () => undefined,
    getFlag: () => false,
    sendUserMessage: () => undefined,
  };
  const ctx = {
    isIdle: () => true,
    ui: { setStatus: () => undefined, notify: () => undefined },
  };

  readonlyMode(pi as never);
  const beforeAgentStart = events.get('before_agent_start')!;
  const run = async () => {
    const event = { systemPromptOptions: { sections: {} as Record<string, string | null> } };
    await beforeAgentStart(event, ctx);
    return event.systemPromptOptions.sections;
  };

  // Disabled from the start: the section key is never created.
  assert.deepEqual(await run(), {});

  // Enabled: the instructions land under the extension's section key.
  await commands.get('readonly')!.handler('', ctx);
  const instructions = (await run())['readonly-mode'] ?? '';
  assert.match(instructions, /\[READ-ONLY MODE ACTIVE\]/);
  assert.match(instructions, /Tests and static checks are allowed/);
  assert.match(instructions, /custom tools are outside this mode's enforcement scope/);
  for (const toolName of ['replace_match', 'copy', 'move', 'undo_last_change']) {
    assert.match(instructions, new RegExp(`\\b${toolName}\\b`));
  }
  assert.match(instructions, /including nested calls/);

  // Disabled again: the same key is overwritten with null (removal patch).
  await commands.get('readonly')!.handler('', ctx);
  assert.deepEqual(await run(), { 'readonly-mode': null });

  // The run after the removal writes nothing.
  assert.deepEqual(await run(), {});
});

// Keep policy assertions at Pi's real event-dispatch boundary.
function createReadonlyRunner() {
  const handlers = new Map<string, Array<(...args: any[]) => unknown>>();
  let toggle: (args: string, ctx: any) => Promise<void>;
  readonlyMode({
    on: (name: string, handler: (...args: any[]) => unknown) => handlers.set(name, [handler]),
    registerCommand: (_name: string, command: { handler: typeof toggle }) => {
      toggle = command.handler;
    },
    registerShortcut: () => undefined,
    registerFlag: () => undefined,
    appendEntry: () => undefined,
    getFlag: () => false,
    sendUserMessage: () => undefined,
  } as never);

  const runner = new ExtensionRunner(
    [{ path: 'readonly-mode', handlers } as never],
    createExtensionRuntime(),
    process.cwd(),
    SessionManager.inMemory(),
    {} as never, // No model access is needed for tool_call dispatch.
  );
  return { runner, toggle: () => toggle('', runner.createContext()) };
}

const mutationInputs: Record<string, Record<string, unknown>> = {
  edit: { path: 'example.txt', oldText: 'old', newText: 'new' },
  write: { path: 'example.txt', content: 'new' },
  replace: { remove_from: 'abcd', remove_to: 'abcd', text: 'new' },
  replace_match: { replace_from: 'abcd', replace_to: 'abcd', old_string: 'old', new_string: 'new' },
  insert: { anchor: 'abcd', direction: 'after', text: 'new' },
  copy: { source_from: 'abcd', source_to: 'abcd', insert_after: 'efgh' },
  move: { source_from: 'abcd', source_to: 'abcd', insert_after: 'efgh' },
  undo_last_change: { path: 'example.txt' },
};

for (const parentToolCallId of [undefined, 'codemode-call']) {
  const route = parentToolCallId ? 'nested' : 'direct';
  const toolEvent = (toolName: string, input: Record<string, unknown>): ToolCallEvent => ({
    type: 'tool_call',
    toolName,
    toolCallId: parentToolCallId ? `${parentToolCallId}/1` : 'model-call',
    ...(parentToolCallId ? { parentToolCallId } : {}),
    input,
  });

  for (const [toolName, input] of Object.entries(mutationInputs)) {
    test(`Pi runner blocks ${route} ${toolName} only while readonly is enabled`, async () => {
      const { runner, toggle } = createReadonlyRunner();
      const event = toolEvent(toolName, input);
      assert.equal(await runner.emitToolCall(event), undefined);
      await toggle();
      assert.deepEqual(await runner.emitToolCall(event), {
        block: true,
        reason: 'Read-only mode: file modifications are not allowed. Use /readonly to exit read-only mode first.',
      });
      await toggle();
      assert.equal(await runner.emitToolCall(event), undefined);
    });
  }

  test(`Pi runner preserves ${route} non-mutating and custom tool boundaries`, async () => {
    const { runner, toggle } = createReadonlyRunner();
    await toggle();
    for (const toolName of ['read', 'grep', 'find', 'ls', 'anchor_grep', 'custom_deploy', 'codemode', 'mcp__example__write']) {
      assert.equal(await runner.emitToolCall(toolEvent(toolName, {})), undefined, toolName);
    }
  });

  test(`Pi runner preserves ${route} bash command policy`, async () => {
    const { runner, toggle } = createReadonlyRunner();
    await toggle();
    for (const command of ['git status && git diff -- README.md', 'npm test', 'tsc --noEmit']) {
      assert.equal(await runner.emitToolCall(toolEvent('bash', { command })), undefined, command);
    }
    for (const input of [{ command: 'git status && rm -rf tmp' }, { command: 'echo changed > example.txt' }, { command: 'node script.js' }, {}]) {
      const result = await runner.emitToolCall(toolEvent('bash', input));
      assert.equal(result?.block, true);
      assert.match(result?.reason ?? '', /Read-only mode: command blocked/);
    }
  });
}

test('legacy readonly-mode-context messages are dropped from request context while disabled', async () => {
  const events = new Map<string, (...args: any[]) => unknown>();
  const commands = new Map<string, { handler: (args: string, ctx2: unknown) => Promise<void> }>();
  const pi = {
    on: (name: string, handler: (...args: any[]) => unknown) => events.set(name, handler),
    registerCommand: (name: string, command: { handler: (args: string, ctx2: unknown) => Promise<void> }) =>
      commands.set(name, command),
    registerShortcut: () => undefined,
    registerFlag: () => undefined,
    appendEntry: () => undefined,
    getFlag: () => false,
    sendUserMessage: () => undefined,
  };
  const ctx = { isIdle: () => true, ui: { setStatus: () => undefined, notify: () => undefined }, sessionManager: { getBranch: () => [] } };

  readonlyMode(pi as never);
  // Disabled (default): stale legacy instruction messages are filtered out;
  // unrelated messages survive untouched.
  const context = (messages: unknown[]) => events.get('context')!({ messages }, ctx);
  const legacy = { role: 'user', customType: 'readonly-mode-context', content: '[READ-ONLY MODE ACTIVE] ...' };
  const keep = { role: 'user', content: 'keep me' };
  assert.deepEqual(await context([legacy, keep]), { messages: [keep] });
  // No legacy messages: no context rewrite at all.
  assert.equal(await context([keep]), undefined);

  // Enabled: legacy messages ride along untouched (the section carries the
  // current instructions; filtering enabled-session history is not this
  // handler's job).
  await commands.get('readonly')!.handler('', ctx);
  assert.equal(await context([legacy, keep]), undefined);
});

test('toggle is refused while the agent is running', async () => {
  const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
  const notices: string[] = [];
  const pi = {
    on: () => undefined,
    registerCommand: (name: string, command: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
      commands.set(name, command),
    registerShortcut: () => undefined,
    registerFlag: () => undefined,
    appendEntry: () => undefined,
    getFlag: () => false,
    sendUserMessage: () => undefined,
  };
  const busyCtx = { isIdle: () => false, ui: { setStatus: () => undefined, notify: (m: string) => notices.push(m) } };

  readonlyMode(pi as never);
  await commands.get('readonly')!.handler('', busyCtx);

  assert.equal(notices.length, 1);
  assert.match(notices[0]!, /idle/);
});

test('Ctrl+Alt+R shortcut toggles and is refused while the agent is running', async () => {
  const shortcuts = new Map<string, { handler: (ctx: unknown) => Promise<void> }>();
  const statuses: Array<string | undefined> = [];
  const notices: string[] = [];
  const pi = {
    on: () => undefined,
    registerCommand: () => undefined,
    registerShortcut: (name: string, shortcut: { handler: (ctx: unknown) => Promise<void> }) =>
      shortcuts.set(name, shortcut),
    registerFlag: () => undefined,
    appendEntry: () => undefined,
    getFlag: () => false,
    sendUserMessage: () => undefined,
  };
  let busy = false;
  const ctx = {
    isIdle: () => !busy,
    ui: {
      setStatus: (_key: string, text: string | undefined) => statuses.push(text),
      notify: (message: string) => notices.push(message),
    },
  };

  readonlyMode(pi as never);

  // While running: refused with the idle notice, nothing toggles.
  busy = true;
  await shortcuts.get('ctrl+alt+r')!.handler(ctx);
  assert.deepEqual(statuses, []);
  assert.equal(notices.length, 1);
  assert.match(notices[0]!, /idle/);

  // Idle: the shortcut toggles read-only on, then back off.
  busy = false;
  await shortcuts.get('ctrl+alt+r')!.handler(ctx);
  await shortcuts.get('ctrl+alt+r')!.handler(ctx);
  assert.deepEqual(statuses, ['🛡️ readonly', undefined]);
});
