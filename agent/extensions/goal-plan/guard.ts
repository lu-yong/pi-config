/**
 * Drafting guard: the single adjudication point for tool calls while a plan is
 * being drafted. It sees top-level and nested (codemode) calls alike, since
 * Pi runs both through the tool_call hook.
 *
 * - File mutations pass only when the input names a target whose real path
 *   (symlinks resolved) lies inside the plan's real directory. A target that
 *   cannot be read off the input (anchor tools without a path, copy/move), or
 *   whose spelling Pi's built-in tools and the Hashline tools resolve
 *   differently, is blocked, fail-closed.
 * - Bash must pass the command-policy 'drafting' profile: only the listed
 *   inspection commands, no shell expansion, no assignments.
 * - Every other tool passes only when it is named in DRAFTING_TOOLS: tools
 *   known to read or ask without writing anything or reaching the network.
 *   Everything else, including codemode, web tools and MCP tools, is blocked.
 *
 * Which tools mutate files is the Read-only command policy's knowledge, not
 * this module's.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { classifyToolCall, DRAFTING_COMMANDS, type UnsafeCommandReason } from "../command-policy/policy.ts";

/**
 * Tools drafting may use: reading and searching local files and the session,
 * asking the user, inspecting (not starting or steering) subagents and
 * pi-goal-x goals, and the plan's own proposal tool. Not included on purpose:
 * codemode (its scripts call models and spill output to temporary files
 * outside the tool_call hook) and web tools (they reach the network and write
 * local caches).
 */
export const DRAFTING_TOOLS: ReadonlySet<string> = new Set([
	"read", "grep", "find", "ls", "recall",
	"ask_user_question",
	"agent_types", "agent_status", "agent_output", "agent_wait",
	"get_goal",
	"propose_plan_goal",
]);

export const BASH_ADVICE =
	`Plan drafting bash runs only these commands: ${[...DRAFTING_COMMANDS].join(", ")}; every segment of a compound command must be one of them, with no unquoted globs, braces or ~, no $ outside single quotes, and no variable assignments. Use the read, grep, find and ls tools to read and search files; git is not available while drafting.`;

function bashRejection(reason: UnsafeCommandReason): string {
	if (reason.kind === "unparsable") {
		return `Plan drafting blocked this bash command: it could not be parsed into plain read-only segments. Redirects other than stderr to /dev/null (2>/dev/null), backticks, $(), subshells, and unbalanced quotes are always rejected. ${BASH_ADVICE}`;
	}
	return `Plan drafting blocked this bash command at segment \`${reason.segment}\`: that segment is not an approved read-only command. The remaining segments were not the problem — rerun without this one. ${BASH_ADVICE}`;
}

/**
 * Resolve a tool's path argument, or undefined when Pi's built-in file tools
 * and the Hashline anchor tools would read it differently. Both expand `~`
 * and resolve against cwd; only the built-ins strip a leading `@`, turn
 * `file://` URLs into paths and normalize unicode spaces (Pi 1.8.0
 * utils/paths.js; pi-hashline-edit-pro src/paths.ts toCwd). Such spellings
 * are refused rather than guessed.
 */
export function resolveToolPath(input: string, cwd: string): string | undefined {
	if (input.startsWith("@") || /^file:/i.test(input) || /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/.test(input)) return undefined;
	const expanded = input === "~" ? os.homedir() : input.startsWith("~/") ? path.join(os.homedir(), input.slice(2)) : input;
	return path.resolve(cwd, expanded);
}

/**
 * The real path a write to `target` lands on: the nearest existing ancestor
 * with symlinks resolved, plus the parts still to be created. Undefined when
 * it cannot be known (a dangling symlink, an unreadable directory), or when
 * the target is an existing file with more than one hard link: a write in
 * place would change every name of that file, some of them outside the plan.
 */
function realWriteTarget(target: string): string | undefined {
	let existing = target;
	const rest: string[] = [];
	for (;;) {
		try {
			fs.lstatSync(existing);
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
			const parent = path.dirname(existing);
			if (parent === existing) return undefined;
			rest.unshift(path.basename(existing));
			existing = parent;
		}
	}
	try {
		const real = path.join(fs.realpathSync(existing), ...rest);
		// Check the file the write really lands on, after any symlink: a link to a hard-linked file counts too.
		if (rest.length === 0) {
			const stat = fs.statSync(real);
			if (!stat.isDirectory() && stat.nlink > 1) return undefined;
		}
		return real;
	} catch {
		return undefined;
	}
}

function isInside(root: string, target: string): boolean {
	const relative = path.relative(root, target);
	return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export type DraftingCall = {
	/** The plan's real directory (see realPlanRoot), or undefined when it does not resolve inside the working directory. */
	realPlanRoot: string | undefined;
	/** The plan directory as the model sees it, for messages. */
	planDir: string;
	cwd: string;
	toolName: string;
	input: unknown;
};

/** Pi's block shape, or undefined when the call may run. */
export function gateDraftingToolCall(call: DraftingCall): { block: true; reason: string } | undefined {
	const verdict = classifyToolCall(call.toolName, call.input, "drafting");
	if (verdict.kind === "unsafe-command") return { block: true, reason: bashRejection(verdict.reason) };
	if (verdict.kind === "file-mutation") {
		const resolved = verdict.path === undefined ? undefined : resolveToolPath(verdict.path, call.cwd);
		const real = resolved === undefined ? undefined : realWriteTarget(resolved);
		if (real !== undefined && call.realPlanRoot !== undefined && isInside(call.realPlanRoot, real)) return undefined;
		const why = verdict.path === undefined
			? "this call does not name a target file the drafting guard can verify"
			: "this call targets a file outside it (symlinks are resolved; hard-linked files, and paths starting with @ or file: or containing unicode spaces, are refused)";
		return {
			block: true,
			reason: `Plan drafting blocked ${call.toolName}: file changes are only allowed inside ${call.planDir}/, and ${why}. Use write or edit with a path inside it; anchor edit tools pass only when they carry such a path, and copy/move are always blocked while drafting.`,
		};
	}
	if (call.toolName === "bash" || DRAFTING_TOOLS.has(call.toolName)) return undefined;
	return {
		block: true,
		reason: `Plan drafting blocked ${call.toolName}: only tools without side effects are available while drafting (${[...DRAFTING_TOOLS].join(", ")}, bash with read-only commands, and file changes inside ${call.planDir}/). The goal is created through propose_plan_goal after the user confirms.`,
	};
}
