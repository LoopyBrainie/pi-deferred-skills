import { formatSkillsForPrompt } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
	buildNotice,
	escapeXml,
	renderDeferredSection,
	resolveFileReadTool,
} from "../src/render.ts";
import { renderTakeoverSection } from "../src/takeover.ts";
import type { SkillInfo } from "../src/types.ts";

function skill(name: string, extra: Partial<SkillInfo> = {}): SkillInfo {
	return {
		name,
		description: `Description of ${name}`,
		filePath: `/skills/${name}/SKILL.md`,
		baseDir: `/skills/${name}`,
		disableModelInvocation: false,
		...extra,
	};
}

describe("resolveFileReadTool", () => {
	it("returns read when read is a declared tool", () => {
		expect(resolveFileReadTool(["read", "bash"], [])).toBe("read");
	});

	it("returns bash when only bash is a declared tool", () => {
		expect(resolveFileReadTool(["bash", "edit"], [])).toBe("bash");
	});

	it("returns indirect when the reader tool is hidden", () => {
		expect(resolveFileReadTool(["read", "bash"], ["read", "bash"])).toBe("indirect");
	});

	it("returns undefined when no reader tool is available", () => {
		expect(resolveFileReadTool(["edit", "write"], [])).toBeUndefined();
		expect(resolveFileReadTool([], [])).toBeUndefined();
	});

	it("prefers read over bash", () => {
		expect(resolveFileReadTool(["bash", "read"], [])).toBe("read");
	});

	it("falls back to indirect when bash is hidden but read is merely not selected", () => {
		expect(resolveFileReadTool(["bash"], ["bash"])).toBe("indirect");
	});
});

describe("escapeXml", () => {
	it("escapes the five xml metacharacters", () => {
		expect(escapeXml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&apos;");
	});
});

describe("renderDeferredSection", () => {
	it("lists the name and the location but never the description", () => {
		const section = renderDeferredSection([skill("pdf-tools")], "NOTICE");
		expect(section).toContain("<name>pdf-tools</name>");
		expect(section).toContain("<location>/skills/pdf-tools/SKILL.md</location>");
		expect(section).not.toContain("Description of pdf-tools");
		expect(section).not.toContain("<description>");
	});

	it("includes the notice", () => {
		expect(renderDeferredSection([skill("a")], "NOTICE-TEXT")).toContain("NOTICE-TEXT");
	});

	it("escapes xml metacharacters in names and locations", () => {
		const section = renderDeferredSection([skill("a&b", { filePath: "/x/<y>.md" })], "N");
		expect(section).toContain("<name>a&amp;b</name>");
		expect(section).toContain("<location>/x/&lt;y&gt;.md</location>");
	});

	it("renders an empty body when there is nothing deferred", () => {
		const section = renderDeferredSection([], "NOTICE");
		expect(section).not.toContain("<skill>");
	});
});

describe("renderTakeoverSection", () => {
	it("keeps pi's native default entries byte identical", () => {
		const defaults = [skill("alpha"), skill("beta")];
		const section = renderTakeoverSection(defaults, [skill("gamma")], "read", "NOTICE");
		expect(section).toBeDefined();

		const native = formatSkillsForPrompt(defaults as never, "read").trim();
		const nativeBody = native.slice(native.indexOf("<available_skills>"), native.length);
		const ours = section as string;
		// every native default entry appears verbatim in our merged block
		for (const entry of nativeBody.split("\n").slice(1, -1)) {
			expect(ours).toContain(entry);
		}
	});

	it("preserves pi's native header lines verbatim", () => {
		const section = renderTakeoverSection([skill("alpha")], [skill("gamma")], "read", "NOTICE");
		expect(section).toContain(
			"The following skills provide specialized instructions for specific tasks.",
		);
		expect(section).toContain(
			"Use the read tool to load a skill's file when the task matches its description.",
		);
		expect(section).toContain(
			"Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
		);
	});

	it("appends name-only entries for the deferred skills", () => {
		const section = renderTakeoverSection([skill("alpha")], [skill("gamma")], "read", "NOTICE");
		expect(section).toContain("<name>gamma</name>");
		expect(section).toContain("<location>/skills/gamma/SKILL.md</location>");
		expect(section).not.toContain("Description of gamma");
	});

	it("places the notice inside the available_skills block", () => {
		const section = renderTakeoverSection([skill("alpha")], [skill("gamma")], "read", "NOTICE") as string;
		expect(section.indexOf("NOTICE")).toBeGreaterThan(section.indexOf("<available_skills>"));
		expect(section.indexOf("NOTICE")).toBeLessThan(section.indexOf("</available_skills>"));
	});

	it("fails open when there is no default skill to derive the native block from", () => {
		expect(renderTakeoverSection([], [skill("gamma")], "read", "NOTICE")).toBeUndefined();
	});

	it("uses the bash wording when bash is the reader", () => {
		const section = renderTakeoverSection([skill("alpha")], [skill("gamma")], "bash", "NOTICE");
		expect(section).toContain("Use bash to load a skill's file when the task matches its description.");
	});
});

describe("buildNotice", () => {
	it("explains the name-only entries and points at the search tool", () => {
		const notice = buildNotice("separate", "read");
		expect(notice).toContain("skills_search");
		expect(notice).toContain("read");
		expect(notice.toLowerCase()).toContain("name only");
	});

	it("uses a different wording for the takeover mode", () => {
		expect(buildNotice("takeover", "read")).not.toBe(buildNotice("separate", "read"));
	});

	it("names the reader pi will actually use", () => {
		expect(buildNotice("separate", "bash")).toContain("bash");
		expect(buildNotice("separate", "indirect")).not.toContain("the read tool");
		expect(buildNotice("separate", "read")).toContain("the read tool");
	});
});
