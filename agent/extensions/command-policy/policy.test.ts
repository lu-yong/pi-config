import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';

import {
  classifyToolCall,
  explainUnsafeCommand,
  FILE_MUTATION_TOOLS,
  isFileMutationTool,
  isSafeShellCommand,
  DRAFTING_COMMANDS,
} from './policy.ts';

describe('read-only command policy', () => {
  test('allows read-only shell commands and validates every compound segment', () => {
    for (const command of [
      'rg -n "TODO" agent | head -20',
      'git status && git diff -- README.md',
      'FOO=bar env | sort',
      'eslint src',
      'tsc --noEmit',
      'cd agent; pwd',
      'printf "%s\\n" "a;b"',
      'ls -la',
      'diff README.md GLOSSARY.md',
      'sdiff -w 200 README.md GLOSSARY.md',
      'sort README.md',
      'uniq input 2>/dev/null',
      'ls -la /vendor/svd /device/svd 2>/dev/null; ls /workspace 2>/dev/null | head; find /home/luyong -maxdepth 4 -type d \\( -name model -o -name native \\) 2>/dev/null | head -50',
    ]) {
      assert.equal(isSafeShellCommand(command), true, command);
    }
  });

  test('rejects unsafe or ambiguous shell syntax fail-closed', () => {
    for (const command of [
      '',
      'git status && rm -rf tmp',
      'echo $(touch marker)',
      'echo `touch marker`',
      'rg TODO > result.txt',
      'rg TODO &',
      'cat <(generate-report)',
      'unknown-command --read-only',
      'env rm -rf tmp',
      'PATH=/tmp env rg TODO',
      '/tmp/rg TODO',
      'find . -delete',
      'sort -o result.txt input.txt',
      'diff --output=result.txt a b',
      'diff -o result.txt a b',
      'sdiff -o result.txt a b',
      'sdiff --output=result.txt a b',
      'sdiff -oresult.txt a b',
      'ls 2>/dev/nullx',
      'ls 2>/tmp/error.log',
      'ls 2>>/dev/null',
      'ls 1>/dev/null',
      'ls 2 > /dev/null',
      'uniq input "2">/dev/null',
      "uniq input '2'>/dev/null",
      'uniq input \\2>/dev/null',
      "uniq input 2''>/dev/null",
    ]) {
      assert.equal(isSafeShellCommand(command), false, command);
    }
  });

  test('uses command-specific policies for version control, network, and package tools', () => {
    for (const command of [
      'git log --oneline -5',
      'git branch --list "feature/*"',
      'git remote -v',
      'curl -fsSL https://example.com',
      'wget -qO- https://example.com',
      'npm test',
      'npm run lint',
      'pnpm typecheck',
      'cargo test',
      'go vet ./...',
      'pytest -q',
    ]) {
      assert.equal(isSafeShellCommand(command), true, command);
    }

    for (const command of [
      'git clean -fd',
      'git branch new-branch',
      'git remote -v add origin https://example.com/repo.git',
      'git config --list --unset user.name',
      'curl -o result.json https://example.com',
      'curl -sSLo result.json https://example.com',
      'curl --json "{}" https://example.com',
      'curl -X POST https://example.com',
      'wget https://example.com',
      'wget -qO- -o wget.log https://example.com',
      'npm install',
      'npm audit --fix',
      'npm run build',
      'npm run deploy',
      'cargo clippy --fix',
      'eslint --fix src',
      'tsc',
      'python script.py',
      'node script.js',
      'xcodebuild test',
    ]) {
      assert.equal(isSafeShellCommand(command), false, command);
    }
  });

  test('gates bun and swift scripts the same way as npm run', () => {
    // `bun run <script>` executes arbitrary package.json scripts, so it must
    // stay behind the APPROVED_SCRIPT whitelist like `npm run` above.
    for (const command of [
      'bun test',
      'bun run lint',
      'bun run test:unit',
      'swift test',
      'swift package describe',
      'swift --version',
    ]) {
      assert.equal(isSafeShellCommand(command), true, command);
    }

    for (const command of [
      'bun run build',
      'bun install',
      'swift build',
    ]) {
      assert.equal(isSafeShellCommand(command), false, command);
    }
  });

  test('blocks output-file write vectors for uniq, yq, and read-only git subcommands', () => {
    for (const command of [
      'uniq input',
      'cat input | uniq -',
      'yq ".a" config.yaml',
    ]) {
      assert.equal(isSafeShellCommand(command), true, command);
    }

    // uniq with two positional arguments writes the second one; yq -i rewrites
    // its input in place; --output turns a read-only git subcommand into a write.
    for (const command of [
      'uniq input output',
      'uniq -- -input -output',
      'cat input | uniq - output',
      '/usr/bin/../../tmp/evil',
      'yq -i ".a=1" config.yaml',
      'yq --in-place ".a=1" config.yaml',
      'git diff --output=result.txt a b',
      'git diff --output result.txt a b',
      'git show --output=result.txt HEAD',
    ]) {
      assert.equal(isSafeShellCommand(command), false, command);
    }
  });

  test('blocks curl upload and disk-write flags beyond -o and --json', () => {
    assert.equal(isSafeShellCommand('curl -X HEAD https://example.com'), true);

    for (const command of [
      'curl -T upload.txt https://example.com',
      'curl --upload-file upload.txt https://example.com',
      'curl -O https://example.com',
      'curl -F name=@file https://example.com',
      'curl -K cfg https://example.com',
      'curl --output-dir out https://example.com',
      'curl --dump-header headers.txt https://example.com',
    ]) {
      assert.equal(isSafeShellCommand(command), false, command);
    }
  });

  test('applies the policy to commands nested under command, time, and timeout', () => {
    for (const command of [
      'command -v rg',
      'command git status',
      'time git status',
      'time -p git status',
      'timeout 5s git status',
    ]) {
      assert.equal(isSafeShellCommand(command), true, command);
    }

    for (const command of [
      'command',
      'command rm -rf tmp',
      'time rm -rf tmp',
      'timeout 5 rm -rf tmp',
    ]) {
      assert.equal(isSafeShellCommand(command), false, command);
    }
  });

  test('allows git global options and read-only subcommand aliases without mutations', () => {
    for (const command of [
      'git -C agent status',
      'git --no-pager log -1',
      'git --paginate status',
      'git --version',
      'git stash list',
      'git stash show',
      'git tag',
      'git tag -l',
      'git worktree list',
      'git reflog',
      'git reflog show',
      'git submodule status',
      'git config --get user.name',
      'git config --list',
      'git remote get-url origin',
    ]) {
      assert.equal(isSafeShellCommand(command), true, command);
    }

    for (const command of [
      'git stash pop',
      'git tag v1.0',
      'git worktree add ../x main',
      'git -C agent push',
    ]) {
      assert.equal(isSafeShellCommand(command), false, command);
    }
  });

  test('drafting profile runs only the listed inspection commands, without shell expansion or assignments', () => {
    for (const command of [
      'pwd && ls -la',
      'ls -la src | head -5',
      'cat README.md | head -20',
      'grep -rn "TODO" agent | head -20',
      "grep -n '$HOME' agent/x.ts",
      'grep -n \\$x agent',
      'tail -n 5 log.txt',
      'stat -f %z file',
      'realpath ../x && basename a/b && dirname a/b',
      'which node',
      'cd agent && ls',
    ]) {
      assert.equal(isSafeShellCommand(command, 'drafting'), true, command);
    }

    for (const command of [
      // Not on the list, whatever 'standard' says about them.
      'git status', 'rg -n TODO agent', 'rg --hostname-bin ./x -n TODO', 'fd -e ts', 'find . -name x', 'tree -L 2',
      'bat README.md', 'less README.md', 'man ls', 'xxd input', 'jq . package.json', 'sort -u input', 'diff a b',
      'npm test', 'pytest -q', 'tsc --noEmit', 'curl https://example.com', 'ping -c 1 example.com', 'yq . a.yaml',
      'env ls', 'command ls', 'time ls', 'timeout 5 ls', 'printf %s x', 'file x',
      'uniq input', 'cat x | uniq', 'cat x | uniq - out.txt',
      'du -sh agent', 'wc -l x', 'du --libxo json agent', 'wc --libxo=json x',
      // 'standard' checks still apply to listed commands.
      'ls > out.txt', 'cat x | tee y',
      // Shell expansion: the checked arguments would not be the ones run.
      'cat src/*.ts', 'ls src/{a,b}', 'cat ~/.ssh/config', 'cat $HOME/x', 'grep "$OPTS" agent', 'grep "${X}" agent', 'uniq ? out',
      // Line continuations are joined like the shell does before checking.
      'cat a\\\n | tee b',
      // Assignments change how later segments resolve.
      'PATH=/tmp/evil && ls', 'PATH=/tmp/evil', 'X=1 ls',
      // Command paths that leave the trusted directories.
      '/usr/bin/../../tmp/x', '/bin/./ls',
      'git status && rm -rf tmp', 'echo $(touch marker)', 'pwd\nrm -rf /tmp/drafting-escape',
    ]) {
      assert.equal(isSafeShellCommand(command, 'drafting'), false, command);
    }

    // The standard profile keeps its wider surface.
    for (const command of ['git status', 'rg -n TODO agent', 'npm test', 'pytest -q', 'curl -fsSL https://example.com', 'jq .name package.json', 'cat src/*.ts']) {
      assert.equal(isSafeShellCommand(command), true, command);
    }
  });

  test('no drafting command links libxo, whose --libxo option loads encoder libraries', { skip: process.platform !== 'darwin' }, () => {
    const builtins = new Set(['cd', 'echo', 'pwd']);
    for (const command of DRAFTING_COMMANDS) {
      const lookup = spawnSync('/bin/sh', ['-c', `command -v ${command}`], { encoding: 'utf8' });
      assert.equal(lookup.status, 0, `${command} is not found`);
      const which = lookup.stdout.trim();
      if (!which.startsWith('/')) {
        assert.ok(builtins.has(command), `${command} resolves to ${which}, not a known builtin`);
        continue;
      }
      const otool = spawnSync('otool', ['-L', which], { encoding: 'utf8' });
      assert.equal(otool.status, 0, `otool -L ${which} failed: ${otool.stderr}`);
      assert.ok(otool.stdout.includes(which), `otool -L ${which} printed no library list`);
      assert.ok(!otool.stdout.includes('libxo'), `${command} (${which}) links libxo`);
    }
  });

  test('exported drafting-command list pins the drafting profile surface', () => {
    // Callers derive user-facing messages from this export; membership is the
    // contract, so an accidental addition must fail here, not silently widen
    // the drafting surface.
    assert.deepEqual([...DRAFTING_COMMANDS].sort(), [
      'basename', 'cat', 'cd', 'cut', 'dirname', 'echo', 'egrep', 'fgrep', 'grep', 'head', 'id', 'ls', 'nl',
      'pwd', 'readlink', 'realpath', 'stat', 'tail', 'uname', 'which', 'whoami',
    ]);
  });

  test('names the rejected segment so callers can explain the block', () => {
    assert.equal(explainUnsafeCommand('pwd && git status'), undefined);

    assert.deepEqual(explainUnsafeCommand('pwd && rm -rf tmp'), {
      kind: 'segment',
      segment: 'rm -rf tmp',
    });
    assert.deepEqual(explainUnsafeCommand('pwd && curl https://example.com', 'drafting'), {
      kind: 'segment',
      segment: 'curl https://example.com',
    });
    // Quotes are stripped: the segment is the parsed argv, not a verbatim slice.
    assert.deepEqual(explainUnsafeCommand('rg TODO | sed -n "1,5p"'), {
      kind: 'segment',
      segment: 'sed -n 1,5p',
    });

    for (const command of ['', 'echo $(touch marker)', 'rg TODO > result.txt', "cat 'unbalanced"]) {
      assert.deepEqual(explainUnsafeCommand(command), { kind: 'unparsable' }, command);
    }
  });
});

describe('tool call classification', () => {
  test('names every file-mutation tool exactly once', () => {
    assert.deepEqual(
      [...FILE_MUTATION_TOOLS],
      ['edit', 'write', 'replace', 'replace_match', 'insert', 'copy', 'move', 'undo_last_change'],
    );
    for (const toolName of FILE_MUTATION_TOOLS) assert.equal(isFileMutationTool(toolName), true, toolName);
    for (const toolName of ['read', 'grep', 'find', 'ls', 'bash', 'undo_last_replace', 'custom_deploy']) {
      assert.equal(isFileMutationTool(toolName), false, toolName);
    }
  });

  test('reports the written file when the input identifies it', () => {
    for (const toolName of ['edit', 'write', 'replace', 'replace_match', 'insert', 'undo_last_change']) {
      assert.deepEqual(
        classifyToolCall(toolName, { path: 'src/app.ts' }),
        { kind: 'file-mutation', path: 'src/app.ts' },
        toolName,
      );
    }
  });

  test('reports an unknown target for pathless calls and for copy/move even with a path', () => {
    for (const input of [{}, { path: '' }, { path: '   ' }, { path: 7 }, null, 'src/app.ts']) {
      assert.deepEqual(classifyToolCall('replace', input), { kind: 'file-mutation', path: undefined });
    }
    for (const toolName of ['copy', 'move']) {
      assert.deepEqual(
        classifyToolCall(toolName, { path: 'src/app.ts' }),
        { kind: 'file-mutation', path: undefined },
        toolName,
      );
    }
  });

  test('routes bash through the command profiles and fails closed on a missing command', () => {
    assert.deepEqual(classifyToolCall('bash', { command: 'git status && pwd' }), { kind: 'read-only' });
    assert.deepEqual(classifyToolCall('bash', { command: 'git status && rm -rf tmp' }), {
      kind: 'unsafe-command',
      reason: { kind: 'segment', segment: 'rm -rf tmp' },
      command: 'git status && rm -rf tmp',
    });
    assert.deepEqual(classifyToolCall('bash', { command: 'curl https://example.com' }), { kind: 'read-only' });
    assert.equal(classifyToolCall('bash', { command: 'curl https://example.com' }, 'drafting').kind, 'unsafe-command');
    assert.deepEqual(classifyToolCall('bash', {}), {
      kind: 'unsafe-command',
      reason: { kind: 'unparsable' },
      command: undefined,
    });
  });

  test('leaves read tools and custom tools outside the policy', () => {
    for (const toolName of ['read', 'grep', 'find', 'ls', 'custom_deploy', 'undo_last_replace']) {
      assert.deepEqual(classifyToolCall(toolName, { path: 'src/app.ts' }), { kind: 'read-only' }, toolName);
    }
  });
});
