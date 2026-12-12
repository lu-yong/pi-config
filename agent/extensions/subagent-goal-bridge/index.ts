import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Temporary producer patch for pi-subagent-manager 1.17.0, see upstream #116.
export default function subagentGoalBridge(pi: ExtensionAPI): void {
	pi.events.on("pi-subagent:activity", (event) => {
		if (!event || typeof event !== "object" || !("outstandingAsync" in event)) return;
		const count = event.outstandingAsync;
		if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return;
		pi.events.emit("pi-goal:busy", { source: "pi-subagent-manager", count });
	});
}
