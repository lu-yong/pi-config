/**
 * Read-only command policy: the single classifier deciding whether a tool
 * call may run without mutating the local workspace — which tools change
 * files (and which file, when the input says), and whether a bash command is
 * read-only.
 *
 * Shared by readonly-mode enforcement and the goal-plan drafting guard.
 * Profiles are subtractive: 'standard' is the full read-only surface;
 * 'drafting' accepts only the commands in DRAFTING_COMMANDS (each still
 * passing the 'standard' checks), with no shell expansion (unquoted globs,
 * braces and ~; $ outside single quotes: the checked arguments must be the
 * ones that run) and no variable assignments. Anything the parser cannot
 * classify is unsafe (fail-closed), and every segment of a pipeline or
 * compound command is checked independently.
 */

export type CommandProfile = 'standard' | 'drafting';

/**
 * Why a command was rejected: 'unparsable' when the tokenizer could not reduce
 * it to plain command segments (fail-closed), 'segment' when a specific segment
 * is not an approved read-only command.
 */
export type UnsafeCommandReason =
  | { kind: 'unparsable' }
  | { kind: 'segment'; segment: string };

/**
 * The only commands the 'drafting' profile runs: simple inspection commands
 * whose options can neither start another program nor write a file, nor
 * change how later segments resolve (no printf -v, env, command, time,
 * timeout). Everything else, including commands the 'standard' profile
 * accepts, is rejected: a deny list of dangerous options kept missing some
 * (rg --pre and --hostname-bin, fd -x, xxd's output argument, git helpers),
 * so 'drafting' names what it allows instead. Each command still passes the
 * 'standard' checks too. Left out on purpose: uniq (its second operand is an
 * output file), jq (it reads files named in its options and the
 * environment), du and wc (they link libxo, whose --libxo option loads
 * encoder libraries). None of the listed binaries links libxo (checked with
 * otool -L on macOS). grep
 * decompresses in-process (linked zlib, bzip2, lzma). Searching and listing
 * are better done with the read, grep, find and ls tools.
 * Exported so callers that describe the policy can derive the list.
 */
export const DRAFTING_COMMANDS: ReadonlySet<string> = Object.freeze(new Set([
  'basename',
  'cat',
  'cd',
  'cut',
  'dirname',
  'echo',
  'egrep',
  'fgrep',
  'grep',
  'head',
  'id',
  'ls',
  'nl',
  'pwd',
  'readlink',
  'realpath',
  'stat',
  'tail',
  'uname',
  'which',
  'whoami',
]));

/**
 * Every tool that changes local files: pi's built-in edit and write, plus the
 * pi-hashline-edit-pro anchor tools. The single copy of this list — callers
 * that enforce, describe, or react to file mutations derive from it.
 */
export const FILE_MUTATION_TOOLS: readonly string[] = Object.freeze([
  'edit',
  'write',
  'replace',
  'replace_match',
  'insert',
  'copy',
  'move',
  'undo_last_change',
]);

const FILE_MUTATION_TOOL_SET: ReadonlySet<string> = new Set(FILE_MUTATION_TOOLS);

/**
 * Transfer tools take a path that may name the source or the destination, so
 * the file they write cannot be read off the input.
 */
const UNLOCATABLE_TARGET_TOOLS: ReadonlySet<string> = new Set(['copy', 'move']);

export function isFileMutationTool(toolName: string): boolean {
  return FILE_MUTATION_TOOL_SET.has(toolName);
}

/**
 * What one tool call does to the local workspace.
 * - 'read-only': not a file-mutation tool and not an unsafe bash command.
 *   Custom tools, MCP and skills land here; they are outside this policy.
 * - 'file-mutation': `path` is the file the call writes, exactly as given in
 *   the input, or undefined when the input does not identify it (anchor tools
 *   without a path, and copy/move always). Callers must fail closed on undefined.
 * - 'unsafe-command': a bash call the profile rejects; `command` is undefined
 *   when the input carried no command string.
 */
export type ToolCallVerdict =
  | { kind: 'read-only' }
  | { kind: 'file-mutation'; path: string | undefined }
  | { kind: 'unsafe-command'; reason: UnsafeCommandReason; command: string | undefined };

/** Classify one tool call. The only question callers need to ask this module. */
export function classifyToolCall(
  toolName: string,
  input: unknown,
  profile: CommandProfile = 'standard',
): ToolCallVerdict {
  if (FILE_MUTATION_TOOL_SET.has(toolName)) {
    const path = UNLOCATABLE_TARGET_TOOLS.has(toolName) ? undefined : stringField(input, 'path');
    return { kind: 'file-mutation', path: path?.trim() ? path : undefined };
  }
  if (toolName !== 'bash') return { kind: 'read-only' };
  const command = stringField(input, 'command');
  if (command === undefined) return { kind: 'unsafe-command', reason: { kind: 'unparsable' }, command };
  const reason = explainUnsafeCommand(command, profile);
  return reason ? { kind: 'unsafe-command', reason, command } : { kind: 'read-only' };
}

function stringField(input: unknown, field: string): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const value = (input as Record<string, unknown>)[field];
  return typeof value === 'string' ? value : undefined;
}

const SAFE_COMMANDS = new Set([
  'apropos',
  'arch',
  'basename',
  'bat',
  'bzcat',
  'cal',
  'cat',
  'cmp',
  'comm',
  'cut',
  'date',
  'df',
  'diff',
  'dir',
  'dirname',
  'dog',
  'du',
  'echo',
  'egrep',
  'env',
  'fd',
  'fgrep',
  'file',
  'fold',
  'free',
  'grep',
  'groups',
  'head',
  'hexdump',
  'help',
  'host',
  'hostname',
  'htop',
  'id',
  'info',
  'jobs',
  'jq',
  'less',
  'locate',
  'ls',
  'lsof',
  'man',
  'mlocate',
  'more',
  'nl',
  'nslookup',
  'od',
  'ping',
  'printenv',
  'printf',
  'ps',
  'pt',
  'pwd',
  'readlink',
  'realpath',
  'rg',
  'ripgrep',
  'sdiff',
  'sort',
  'stat',
  'strings',
  'tail',
  'tldr',
  'top',
  'traceroute',
  'tree',
  'type',
  'uname',
  'uniq',
  'uptime',
  'wc',
  'whatis',
  'whereis',
  'which',
  'whoami',
  'whois',
  'xxd',
  'xzcat',
  'yq',
  'zcat',
  'zdiff',
  'zgrep',
  'zless',
  'zmore',
]);

const READ_ONLY_GIT_COMMANDS = new Set([
  'blame',
  'describe',
  'diff',
  'for-each-ref',
  'grep',
  'log',
  'ls-files',
  'ls-remote',
  'ls-tree',
  'merge-base',
  'name-rev',
  'rev-list',
  'rev-parse',
  'shortlog',
  'show',
  'show-ref',
  'status',
]);

const APPROVED_SCRIPT = /^(test|lint|typecheck|type-check|check)(:[A-Za-z0-9_.-]+)?$|^format:check$/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * Otherwise read-only commands that grow a write vector via an output-file
 * option (-o FILE / --output=FILE). None of them has an unrelated flag starting
 * with -o, so the whole -o prefix can be rejected.
 */
const OUTPUT_FILE_COMMANDS = new Set(['diff', 'sdiff', 'sort']);

export function isSafeShellCommand(command: string, profile: CommandProfile = 'standard'): boolean {
  return explainUnsafeCommand(command, profile) === undefined;
}

/**
 * Same classification as isSafeShellCommand, but names why the command was
 * rejected so callers can tell the user which part failed. Returns undefined
 * when the command is safe. `segment` is the normalized (quote-stripped) argv
 * of the first rejected segment, not a verbatim slice of the input.
 */
export function explainUnsafeCommand(
  command: string,
  profile: CommandProfile = 'standard',
): UnsafeCommandReason | undefined {
  const expansions: boolean[] = [];
  const commands = parseCompoundCommand(command, expansions);
  if (commands === undefined) return { kind: 'unparsable' };
  // Under 'drafting' the arguments checked must be the arguments run: no unquoted shell expansion.
  const rejected = commands.find((argv, index) => (profile === 'drafting' && expansions[index]) || !isSafeArgv(argv, profile));
  if (!rejected) return undefined;
  return { kind: 'segment', segment: rejected.join(' ') };
}

/** Unquoted characters the shell may expand into a different argument list or path: globs, braces, tilde, variables. `$` also counts inside double quotes. */
const SHELL_EXPANSION = /[*?[\]{}~$]/;

function parseCompoundCommand(command: string, expansions?: boolean[]): string[][] | undefined {
  if (!command.trim()) return undefined;

  const commands: string[][] = [];
  let argv: string[] = [];
  let expands = false;
  let token = '';
  let tokenStarted = false;
  let tokenIsBare = true;
  let quote: 'single' | 'double' | undefined;

  const pushToken = () => {
    if (!tokenStarted) return;
    argv.push(token);
    token = '';
    tokenStarted = false;
    tokenIsBare = true;
  };
  const pushCommand = () => {
    pushToken();
    if (argv.length === 0) return false;
    commands.push(argv);
    expansions?.push(expands);
    argv = [];
    expands = false;
    return true;
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    const next = command[index + 1];

    if (quote === 'single') {
      if (char === "'") quote = undefined;
      else token += char;
      tokenStarted = true;
      continue;
    }

    if (quote === 'double') {
      if (char === '"') {
        quote = undefined;
      } else if (char === '`' || (char === '$' && next === '(')) {
        return undefined;
      } else if (char === '\\' && next === '\n') {
        // Line continuation: the shell removes both characters.
        index += 1;
      } else if (char === '\\') {
        if (next === undefined) return undefined;
        token += next;
        tokenStarted = true;
        index += 1;
      } else {
        if (char === '$') expands = true;
        token += char;
        tokenStarted = true;
      }
      continue;
    }

    if (char === "'" || char === '"') {
      tokenIsBare = false;
      quote = char === "'" ? 'single' : 'double';
      tokenStarted = true;
      continue;
    }
    if (char === '\\' && next === '\n') {
      // Line continuation: the shell removes both characters and joins the two sides.
      index += 1;
      continue;
    }
    if (char === '\\') {
      if (next === undefined) return undefined;
      tokenIsBare = false;
      token += next;
      tokenStarted = true;
      index += 1;
      continue;
    }
    if (char === '`' || (char === '$' && next === '(')) return undefined;
    if (char === '>' && tokenIsBare && token === '2' && command.startsWith('>/dev/null', index)) {
      const afterRedirect = command[index + '>/dev/null'.length];
      if (afterRedirect === undefined || /\s/.test(afterRedirect) || ['&', '|', ';'].includes(afterRedirect)) {
        // Only a bare shell IO number may use this harmless redirection form.
        token = '';
        tokenStarted = false;
        tokenIsBare = true;
        index += '>/dev/null'.length - 1;
        continue;
      }
    }
    if (char === '<' || char === '>' || char === '(' || char === ')') return undefined;

    if (char === '&') {
      if (next !== '&' || !pushCommand()) return undefined;
      index += 1;
      continue;
    }
    if (char === '|') {
      if (!pushCommand()) return undefined;
      if (next === '|') index += 1;
      continue;
    }
    if (char === ';' || char === '\n') {
      if (!pushCommand()) return undefined;
      continue;
    }
    if (/\s/.test(char)) {
      pushToken();
      continue;
    }

    if (SHELL_EXPANSION.test(char)) expands = true;
    token += char;
    tokenStarted = true;
  }

  if (quote || !pushCommand()) return undefined;
  return commands;
}

function isSafeArgv(originalArgv: string[], profile: CommandProfile): boolean {
  let argv = [...originalArgv];
  let leadingAssignments = 0;
  while (argv[0] && ASSIGNMENT.test(argv[0])) {
    leadingAssignments += 1;
    argv = argv.slice(1);
  }
  // A pure assignment (PATH=...) changes how later segments resolve their commands.
  if (profile === 'drafting' && leadingAssignments > 0) return false;
  if (argv.length === 0) return true;
  if (!isTrustedCommandPath(argv[0])) return false;

  const command = basename(argv[0]);
  const args = argv.slice(1);
  if (leadingAssignments > 0 && command !== 'env') return false;
  if (profile === 'drafting' && !DRAFTING_COMMANDS.has(command)) return false;

  if (command === 'cd') return args.every((arg) => !arg.startsWith('-') || /^-[LP]$/.test(arg));
  if (command === 'env') return isSafeEnv(args, leadingAssignments > 0, profile);
  if (command === 'command') {
    if (args[0] === '-v' || args[0] === '-V') return args.length > 1;
    return args.length > 0 && isSafeArgv(args, profile);
  }
  if (command === 'time') {
    const nested = args[0] === '-p' ? args.slice(1) : args;
    return nested.length > 0 && isSafeArgv(nested, profile);
  }
  if (command === 'timeout') {
    const nestedIndex = args.findIndex((arg) => !arg.startsWith('-') && /^\d+(\.\d+)?[smhd]?$/.test(arg));
    return nestedIndex >= 0 && isSafeArgv(args.slice(nestedIndex + 1), profile);
  }

  if (command === 'git') return isSafeGit(args);
  if (command === 'curl') return isSafeCurl(args);
  if (command === 'wget') return isSafeWget(args);
  if (command === 'find') return isSafeFind(args);
  if (command === 'npm' || command === 'pnpm' || command === 'yarn') {
    return isSafePackageCommand(command, args);
  }
  if (command === 'bun') return isSafeBun(args);
  if (command === 'cargo') return isSafeCargo(args);
  if (command === 'go') return isSafeGo(args);
  if (command === 'swift') return isSafeSwift(args);
  if (command === 'pytest' || command === 'vitest' || command === 'jest') return true;
  if (command === 'eslint') return !args.includes('--fix');
  if (command === 'tsc') {
    return (
      args.includes('--noEmit') ||
      args.includes('--showConfig') ||
      args.includes('--version') ||
      args.includes('--help')
    );
  }

  if (!SAFE_COMMANDS.has(command)) return false;
  if (OUTPUT_FILE_COMMANDS.has(command) && writesToOutputFile(args)) return false;
  if (command === 'uniq' && positionalArgs(args).length > 1) return false;
  if (command === 'xxd' && args.some((arg) => arg === '-r' || arg.startsWith('-r'))) return false;
  if (command === 'yq' && args.some((arg) => arg === '-i' || arg === '--in-place')) return false;
  return true;
}

function isSafeEnv(args: string[], inheritedAssignment: boolean, profile: CommandProfile): boolean {
  let index = 0;
  let hasAssignment = inheritedAssignment;
  while (index < args.length) {
    const arg = args[index];
    if (ASSIGNMENT.test(arg)) {
      hasAssignment = true;
      index += 1;
      continue;
    }
    if (['-i', '--ignore-environment', '-0', '--null'].includes(arg)) {
      index += 1;
      continue;
    }
    if ((arg === '-u' || arg === '--unset' || arg === '-C' || arg === '--chdir') && args[index + 1]) {
      index += 2;
      continue;
    }
    if (/^(--unset|--chdir)=/.test(arg) || /^-u.+/.test(arg)) {
      index += 1;
      continue;
    }
    if (arg.startsWith('-')) return false;
    return !hasAssignment && isSafeArgv(args.slice(index), profile);
  }
  return true;
}

function isSafeGit(args: string[]): boolean {
  let index = 0;
  while (index < args.length && args[index].startsWith('-')) {
    const option = args[index];
    if (option === '--version' || option === '--help') return index === args.length - 1;
    if (option === '--no-pager' || option === '--paginate') {
      index += 1;
      continue;
    }
    if (option === '-C' && args[index + 1]) {
      index += 2;
      continue;
    }
    return false;
  }

  const subcommand = args[index];
  const subArgs = args.slice(index + 1);
  if (!subcommand) return false;
  if (subArgs.some((arg) => arg === '--output' || arg.startsWith('--output='))) return false;
  if (subArgs.some((arg) => arg.startsWith('--open-files-in-pager'))) return false;
  if (READ_ONLY_GIT_COMMANDS.has(subcommand)) return true;

  switch (subcommand) {
    case 'branch':
      return isSafeGitBranch(subArgs);
    case 'config':
      if (subArgs.some((arg) =>
        /^(--add|--replace-all|--unset|--unset-all|--rename-section|--remove-section|--edit|-e)$/.test(arg),
      )) return false;
      return subArgs.some((arg) =>
        /^(--get|--get-all|--get-regexp|--get-urlmatch|--list|-l|--show-origin|--show-names|--show-scope)$/.test(arg),
      );
    case 'remote':
      if (subArgs.some((arg) =>
        /^(add|remove|rename|set-branches|set-head|set-url|update|prune)$/.test(arg),
      )) return false;
      return subArgs.length === 0 || ['-v', '--verbose', 'show', 'get-url'].includes(subArgs[0]);
    case 'stash':
      return subArgs[0] === 'list' || subArgs[0] === 'show';
    case 'submodule':
      return subArgs[0] === 'status' || subArgs[0] === 'summary';
    case 'tag':
      return subArgs.length === 0 || subArgs[0] === '--list' || subArgs[0] === '-l';
    case 'worktree':
      return subArgs[0] === 'list';
    case 'reflog':
      return subArgs.length === 0 || subArgs[0] === 'show';
    default:
      return false;
  }
}

function isSafeGitBranch(args: string[]): boolean {
  if (args.length === 0) return true;
  const optionsWithValues = new Set(['--contains', '--no-contains', '--merged', '--no-merged', '--points-at']);
  let index = 0;
  while (index < args.length) {
    const arg = args[index];
    if (['--list', '-a', '--all', '-r', '--remotes', '-v', '-vv', '--verbose', '--no-color'].includes(arg)) {
      index += 1;
      continue;
    }
    if (optionsWithValues.has(arg) && args[index + 1]) {
      index += 2;
      continue;
    }
    if (args[0] === '--list' && !arg.startsWith('-')) {
      index += 1;
      continue;
    }
    return false;
  }
  return true;
}

function isSafeCurl(args: string[]): boolean {
  if (args.length === 0) return false;

  const blockedLong = [
    '--alt-svc', '--config', '--cookie-jar', '--data', '--data-ascii', '--data-binary',
    '--data-raw', '--data-urlencode', '--dump-header', '--etag-save', '--form', '--form-string',
    '--hsts', '--output', '--output-dir', '--remote-header-name', '--remote-name',
    '--remote-name-all', '--remove-on-error', '--trace', '--trace-ascii', '--trace-config',
    '--trace-time', '--upload-file',
  ];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (blockedLong.some((option) => arg === option || arg.startsWith(`${option}=`))) return false;
    if (arg === '--json' || arg.startsWith('--json=')) return false;
    if (arg === '--stderr' || arg.startsWith('--stderr=')) return false;
    if (arg === '-X' || arg === '--request') {
      const method = args[index + 1]?.toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') return false;
      index += 1;
      continue;
    }
    if (arg.startsWith('-X') && !/^\-X(GET|HEAD)$/i.test(arg)) return false;
    if (arg.startsWith('--request=') && !/^--request=(GET|HEAD)$/i.test(arg)) return false;
    if (/^-[^-]*[oOTdFKcD]/.test(arg)) return false;
  }
  return true;
}

function isSafeWget(args: string[]): boolean {
  if (args.length === 0) return false;
  const writesStdout = args.some(
    (arg) => arg === '-O-' || arg === '--output-document=-' || /^-[^-]*O-$/.test(arg),
  );
  const spider = args.includes('--spider');
  if (!writesStdout && !spider) return false;
  return !args.some((arg) =>
    /^(--output-file|--append-output|--config|--directory-prefix|--warc-file)(=|$)/.test(arg) ||
    (/^-[^-]*[oaP]/.test(arg) && !/^-[^-]*O-$/.test(arg)),
  );
}

function isSafeFind(args: string[]): boolean {
  const mutating = new Set([
    '-delete', '-exec', '-execdir', '-fls', '-fprint', '-fprint0', '-fprintf', '-ok', '-okdir',
  ]);
  return !args.some((arg) => mutating.has(arg));
}

function isSafePackageCommand(command: string, args: string[]): boolean {
  const subcommand = args[0];
  if (!subcommand) return false;
  if (['list', 'ls', 'view', 'info', 'show', 'search', 'outdated', 'audit', 'why'].includes(subcommand)) {
    return !args.some((arg) => arg === '--fix' || arg.startsWith('--fix='));
  }
  if (subcommand === 'test' || subcommand === 't') return true;
  if (subcommand === 'run' || subcommand === 'run-script') return APPROVED_SCRIPT.test(args[1] ?? '');
  if ((command === 'pnpm' || command === 'yarn') && APPROVED_SCRIPT.test(subcommand)) return true;
  return false;
}

function isSafeBun(args: string[]): boolean {
  if (args[0] === 'test') return true;
  return args[0] === 'run' && APPROVED_SCRIPT.test(args[1] ?? '');
}

function isSafeCargo(args: string[]): boolean {
  if (args.includes('--fix')) return false;
  if (['test', 'check', 'clippy', 'metadata', 'tree', 'search'].includes(args[0])) return true;
  return args[0] === 'fmt' && args.includes('--check');
}

function isSafeGo(args: string[]): boolean {
  return ['test', 'vet', 'list', 'env', 'version', 'doc'].includes(args[0]);
}

function isSafeSwift(args: string[]): boolean {
  if (args[0] === '--version' || args[0] === '-version' || args[0] === 'test') return true;
  return args[0] === 'package' && ['describe', 'dump-package', 'show-dependencies'].includes(args[1]);
}

function hasOption(args: string[], option: string, allowEquals: boolean): boolean {
  return args.some((arg) => arg === option || (allowEquals && arg.startsWith(`${option}=`)));
}

function writesToOutputFile(args: string[]): boolean {
  return hasOption(args, '--output', true) || args.some((arg) => /^-o/.test(arg));
}

/** Arguments that are not options: a bare `-` (stdin) and everything after `--` count as positional. */
function positionalArgs(args: string[]): string[] {
  const end = args.indexOf('--');
  const options = end < 0 ? args : args.slice(0, end);
  const rest = end < 0 ? [] : args.slice(end + 1);
  return [...options.filter((arg) => arg === '-' || !arg.startsWith('-')), ...rest];
}

function isTrustedCommandPath(command: string): boolean {
  if (!command.includes('/')) return true;
  if (command.split('/').some((part) => part === '..' || part === '.')) return false;
  return ['/bin/', '/usr/bin/', '/usr/sbin/', '/sbin/'].some((prefix) => command.startsWith(prefix));
}

function basename(command: string): string {
  return command.slice(command.lastIndexOf('/') + 1);
}
