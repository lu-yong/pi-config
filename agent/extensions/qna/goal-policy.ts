import { type EventBus, focusedGoalRunning } from "../goal-x-rpc/rpc.ts";

export const ACTIVE_GOAL_QNA_BLOCK_MESSAGE =
	"当前有运行中的 goal，/qna 已禁用，以避免打断目标的自动执行。请先暂停或完成目标后再使用 /qna。";

/** What the policy needs from Pi: the event bus, and the session it asks about (read lazily). */
export type GoalPolicyHost = { events: EventBus | undefined; sessionId(): string };

/**
 * Automatic and manual Q&A must not take control while this session's
 * pi-goal-x goal runs. Without pi-goal-x, when it does not answer, or when the
 * session cannot be read, Q&A stays available.
 */
export async function isQnaSuppressedByActiveGoal(host: GoalPolicyHost): Promise<boolean> {
	try {
		if (!host.events) return false;
		return (await focusedGoalRunning(host.events, host.sessionId())) === true;
	} catch {
		return false;
	}
}

export async function rejectManualQnaForActiveGoal(
	host: GoalPolicyHost,
	notify: (message: string, level: "warning") => void,
): Promise<boolean> {
	if (!(await isQnaSuppressedByActiveGoal(host))) return false;
	notify(ACTIVE_GOAL_QNA_BLOCK_MESSAGE, "warning");
	return true;
}
