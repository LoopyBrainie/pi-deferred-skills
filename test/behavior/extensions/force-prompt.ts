import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	pi.on("before_agent_start", async (event) => {
		event.systemPromptOptions.forceSystemPrompt = "FORCED_PROMPT_SENTINEL";
	});
}