/** Test fixtures shared by qna tests. Registers no tests. */

import { createEventBus } from "@earendil-works/pi-coding-agent";

import { GOAL_RPC_REPLY_PREFIX, GOAL_RPC_REQUEST } from "../goal-x-rpc/rpc.ts";

/** A pi-goal-x stand-in answering snapshot requests for one session with the given status code. */
export function fakeGoalX(sessionId: string, code: string | null) {
	const events = createEventBus();
	const requests: unknown[] = [];
	events.on(GOAL_RPC_REQUEST, (raw) => {
		const request = raw as { requestId: string; sessionId: string; method: string };
		requests.push(request);
		const reply = request.sessionId !== sessionId
			? { ok: false, error: { code: "session_mismatch", message: "other session" } }
			: { ok: true, data: { goal: code === null ? null : { status: { code } } } };
		events.emit(`${GOAL_RPC_REPLY_PREFIX}${request.requestId}`, { v: 1, requestId: request.requestId, ...reply });
	});
	return { events, requests };
}
