/**
 * Plans: where a plan lives, the drafting state kept in the session, what a
 * finished plan must contain, and the pi-goal-x objective it turns into.
 *
 * A plan is a directory `.pi/plans/<slug>/` holding `design.md` (Design and
 * Story Breakdown). Several plans can sit side by side, one per goal. The
 * current plan is persisted as `goal-plan` custom entries on the branch:
 *
 *   idle       no plan in this session
 *   drafting   /plan is writing `slug`
 *   confirmed  the user confirmed `objective`; the pi-goal-x goal is not
 *              created yet (/plan-start-goal creates it, automatically once
 *              the confirming run settles)
 */

import fs from "node:fs";
import path from "node:path";

import { isSessionModelOverride, type SessionModelOverride } from "./settings.ts";

export const PLANS_DIR = ".pi/plans";
export const DESIGN_FILE = "design.md";
export const STATE_ENTRY = "goal-plan";
export const DESIGN_SECTIONS = ["Design", "Story Breakdown"] as const;

export type DraftState =
	| { phase: "idle" }
	| { phase: "drafting"; slug: string; topic: string }
	| ConfirmedPlan;

export type ConfirmedPlan = {
	phase: "confirmed";
	slug: string;
	topic: string;
	objective: string;
	clearContext?: boolean;
	/** The session Pi reserved for the handoff before it shut down the source. */
	handoffSession?: string;
	/** A goal-direct request went out without a definite answer. */
	sent?: boolean;
	/** The settings shown at confirmation. Other settings may require a new confirmation. */
	confirmedWith?: ConfirmedSettings;
	/** Model and/or thinking level to apply in the new implementation session. */
	newSessionOverride?: SessionModelOverride;
};

/** The pi-goal-x settings that change what a confirmed objective does. */
export type ConfirmedSettings = { contractsDisabled: boolean; objectiveMaxChars?: number };

export type PlanPaths = { root: string; design: string };

export function planPaths(cwd: string, slug: string): PlanPaths {
	const root = path.join(cwd, PLANS_DIR, slug);
	return { root, design: path.join(root, DESIGN_FILE) };
}

/** A slug is one path segment of lowercase ASCII letters, digits and dashes. */
export function isValidSlug(slug: unknown): slug is string {
	return typeof slug === "string" && /^[a-z0-9][a-z0-9-]{0,99}$/.test(slug);
}

/** `YYYYMMDD-HHMMSS` in local time, plus up to 40 ASCII letters/digits from the topic. */
export function planSlug(topic: string, now: Date): string {
	const pad = (value: number) => String(value).padStart(2, "0");
	const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	const words = topic.toLowerCase().match(/[a-z0-9]+/g)?.join("-").slice(0, 40).replace(/-+$/, "");
	return words ? `${stamp}-${words}` : stamp;
}

function isDraftState(value: unknown): value is DraftState {
	if (typeof value !== "object" || value === null) return false;
	const state = value as Record<string, unknown>;
	if (state.phase === "idle") return true;
	if (!isValidSlug(state.slug) || typeof state.topic !== "string") return false;
	if (state.phase === "drafting") return true;
	if (state.phase !== "confirmed" || typeof state.objective !== "string" || state.objective === "") return false;
	if (state.clearContext !== undefined && typeof state.clearContext !== "boolean") return false;
	if (state.handoffSession !== undefined && (typeof state.handoffSession !== "string" || !path.isAbsolute(state.handoffSession) || state.clearContext !== true)) return false;
	if (state.sent !== undefined && typeof state.sent !== "boolean") return false;
	if (state.newSessionOverride !== undefined && !isSessionModelOverride(state.newSessionOverride)) return false;
	return state.confirmedWith === undefined || isConfirmedSettings(state.confirmedWith);
}

function isConfirmedSettings(value: unknown): value is ConfirmedSettings {
	if (typeof value !== "object" || value === null) return false;
	const settings = value as Record<string, unknown>;
	return typeof settings.contractsDisabled === "boolean" &&
		(settings.objectiveMaxChars === undefined || (typeof settings.objectiveMaxChars === "number" && Number.isInteger(settings.objectiveMaxChars) && settings.objectiveMaxChars > 0));
}

/** The latest valid drafting state on the branch; anything unreadable means idle. */
export function restoreDraftState(branch: ReadonlyArray<{ type: string; customType?: string; data?: unknown }>): DraftState {
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry.type === "custom" && entry.customType === STATE_ENTRY && isDraftState(entry.data)) return entry.data;
	}
	return { phase: "idle" };
}

const PLAN_ANCESTORS = PLANS_DIR.split("/");

/** Whether `target` is a real directory, not a symlink; undefined when it does not exist. */
function isRealDirectory(target: string): boolean | undefined {
	try {
		const stat = fs.lstatSync(target);
		return stat.isDirectory() && !stat.isSymbolicLink();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		return false;
	}
}

/**
 * The real plan directory, or undefined unless `.pi`, `.pi/plans` and the
 * plan directory are all real directories (no symlinks) under the real
 * working directory. A plan root that points anywhere else, even inside the
 * repository, is not a plan root.
 */
export function realPlanRoot(cwd: string, slug: string): string | undefined {
	if (!isValidSlug(slug)) return undefined;
	let current: string;
	try {
		current = fs.realpathSync(cwd);
	} catch {
		return undefined;
	}
	for (const part of [...PLAN_ANCESTORS, slug]) {
		current = path.join(current, part);
		if (isRealDirectory(current) !== true) return undefined;
	}
	return current;
}

/**
 * Create `.pi` and `.pi/plans` where missing; refuse ones that are not real
 * directories. Another process may create one meanwhile: that is fine when
 * it made a real directory.
 */
function ensurePlansDirectory(cwd: string, mkdir: (target: string) => void): string {
	let current = cwd;
	for (const part of PLAN_ANCESTORS) {
		current = path.join(current, part);
		if (isRealDirectory(current) === undefined) {
			try {
				mkdir(current);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			}
		}
		if (isRealDirectory(current) !== true) throw new Error(`${path.relative(cwd, current)} is not a plain directory (a symlink or a file); refusing to write a plan there.`);
	}
	return current;
}

/**
 * Create a new plan directory with a design skeleton and return its slug.
 * The directory is created exclusively: a slug taken by another plan (two
 * plans started in the same second) gets a numeric suffix instead. `mkdir`
 * is a seam for tests that need another process to win a race.
 */
export function createPlan(cwd: string, topic: string, now: Date, mkdir: (target: string) => void = (target) => fs.mkdirSync(target)): string {
	const plans = ensurePlansDirectory(cwd, mkdir);
	const base = planSlug(topic, now);
	for (let attempt = 1; ; attempt++) {
		const slug = attempt === 1 ? base : `${base}-${attempt}`;
		try {
			mkdir(path.join(plans, slug));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST" && attempt < 100) continue;
			throw error;
		}
		const paths = planPaths(cwd, slug);
		if (!realPlanRoot(cwd, slug)) throw new Error(`${PLANS_DIR}/${slug} is not a plain directory; refusing to write a plan there.`);
		const title = topic.replace(/\s+/g, " ").trim() || "Plan";
		fs.writeFileSync(paths.design, `# ${title}\n\n${DESIGN_SECTIONS.map((section) => `## ${section}\n`).join("\n")}`, { flag: "wx" });
		return slug;
	}
}

const hasContent = (text: string) => text.split(/\r?\n/).some((line) => line.trim() !== "" && !line.trimStart().startsWith("#"));

/** The body of each `## ` section of a markdown document. */
function sections(markdown: string): Map<string, string> {
	const result = new Map<string, string>();
	let current: string | undefined;
	for (const line of markdown.split(/\r?\n/)) {
		const heading = /^##\s+(.+?)\s*$/.exec(line);
		if (heading) {
			current = heading[1];
			result.set(current, "");
		} else if (current !== undefined) {
			result.set(current, `${result.get(current)}${line}\n`);
		}
	}
	return result;
}

/** Why the plan is unfinished, or undefined when every required section has content. */
export function planProblem(paths: PlanPaths, cwd: string): string | undefined {
	const where = (target: string) => path.relative(cwd, target);
	let design: string;
	try {
		design = fs.readFileSync(paths.design, "utf8");
	} catch {
		return `${where(paths.design)} is missing.`;
	}
	const bodies = sections(design);
	const empty = DESIGN_SECTIONS.filter((section) => !hasContent(bodies.get(section) ?? ""));
	if (empty.length) return `${where(paths.design)} has no content under: ${empty.map((section) => `## ${section}`).join(", ")}.`;
	return undefined;
}

export type GoalProposal = {
	objective: string;
	successCriteria: string[];
	constraints: string[];
	outOfScope: string[];
	blockerRule: string;
	verificationContract?: string;
};

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
const items = (values: string[]) => values.map(oneLine).filter(Boolean);
/** How pi-goal-x finds a command to run before the audit (extensions/goal-contract.ts). */
const VERIFY_COMMAND = /verify command:\s*`([^`\n]+)`/i;

/** Why the proposal cannot become a goal, or undefined when it can. */
export function proposalProblem(proposal: GoalProposal): string | undefined {
	const missing = [
		!oneLine(proposal.objective) && "objective",
		items(proposal.successCriteria).length === 0 && "successCriteria",
		items(proposal.constraints).length === 0 && "constraints",
		items(proposal.outOfScope).length === 0 && "outOfScope",
		!oneLine(proposal.blockerRule) && "blockerRule",
	].filter(Boolean);
	if (missing.length) return `These fields must not be empty: ${missing.join(", ")}.`;
	// Check the fields as they will be serialized: whitespace collapsing can join a split "Verify\ncommand:".
	const fields = [proposal.objective, ...proposal.successCriteria, ...proposal.constraints, ...proposal.outOfScope, proposal.blockerRule].map(oneLine);
	if (fields.some((field) => VERIFY_COMMAND.test(field))) {
		return "A `Verify command:` belongs in verificationContract only; pi-goal-x would run one found in any other field.";
	}
	const contract = proposal.verificationContract;
	if (contract !== undefined && /[\r\n]/.test(contract.trim())) return "verificationContract must be a single line.";
	return undefined;
}

/** The command pi-goal-x will run itself before the completion audit, if the contract names one. */
export function verifyCommand(proposal: GoalProposal): string | undefined {
	return proposal.verificationContract ? VERIFY_COMMAND.exec(proposal.verificationContract)?.[1] : undefined;
}

/** The stable part of the blueprint line also identifies goals made by older versions. */
export function blueprintReference(cwd: string, slug: string): string {
	return `Execution blueprint: ${path.relative(cwd, planPaths(cwd, slug).design)}`;
}

/**
 * The objective handed to pi-goal-x's `/goal-direct`, in the shape its own
 * drafting produces. Every field is one line, so no field can start a line
 * of its own; the verification contract is kept verbatim. With contracts
 * disabled in pi-goal-x the contract is left out, so a later change of that
 * setting cannot make the confirmed goal run a command the user was told
 * would not run.
 */
export function buildGoalObjective(proposal: GoalProposal, cwd: string, slug: string, contractsDisabled = false): string {
	const contract = contractsDisabled ? undefined : proposal.verificationContract?.trim();
	return [
		"=== Goal ===",
		`Objective: ${oneLine(proposal.objective)}`,
		`${blueprintReference(cwd, slug)} (Design, Story Breakdown). Read it before starting and follow its implementation order and acceptance criteria. If the plan has multiple milestones worth tracking and goal tasks are enabled, use set_goal_tasks to propose them from the plan before editing code.`,
		`Success criteria: ${items(proposal.successCriteria).join("; ")}`,
		`Boundaries: out of scope: ${items(proposal.outOfScope).join("; ")}`,
		`Constraints: ${items(proposal.constraints).join("; ")}`,
		...(contract ? [`Verification contract: ${contract}`] : []),
		`If blocked: ${oneLine(proposal.blockerRule)}`,
	].join("\n");
}
