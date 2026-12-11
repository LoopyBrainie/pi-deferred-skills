import { describe, expect, it } from "vitest";
import { extractTriggers } from "../src/triggers.ts";

describe("extractTriggers", () => {
	it("reads the triggers array", () => {
		const content = [
			"---",
			"name: pdf-tools",
			"description: Extract text from PDFs",
			"triggers:",
			"  - pdf",
			"  - extract tables",
			"---",
			"",
			"# PDF tools",
		].join("\n");
		expect(extractTriggers(content)).toEqual(["pdf", "extract tables"]);
	});

	it("reads aliases", () => {
		const content = ["---", "name: x", "aliases: [pdf, acrobat]", "---", "body"].join("\n");
		expect(extractTriggers(content)).toEqual(["pdf", "acrobat"]);
	});

	it("accepts a single string", () => {
		const content = ["---", "name: x", "triggers: pdf", "---", "body"].join("\n");
		expect(extractTriggers(content)).toEqual(["pdf"]);
	});

	it("merges triggers and aliases", () => {
		const content = ["---", "name: x", "triggers: [a]", "aliases: [b]", "---", "body"].join("\n");
		expect(extractTriggers(content)).toEqual(["a", "b"]);
	});

	it("returns an empty array when there is no frontmatter", () => {
		expect(extractTriggers("# just a heading")).toEqual([]);
	});

	it("returns an empty array for malformed yaml instead of throwing", () => {
		const content = ["---", "triggers: [unclosed", "---", "body"].join("\n");
		expect(() => extractTriggers(content)).not.toThrow();
		expect(extractTriggers(content)).toEqual([]);
	});

	it("ignores non string entries", () => {
		const content = ["---", "triggers: [a, 3, true]", "---", "body"].join("\n");
		expect(extractTriggers(content)).toEqual(["a"]);
	});

	it("drops empty strings and trims whitespace", () => {
		const content = ["---", "triggers: ['  pdf  ', '']", "---", "body"].join("\n");
		expect(extractTriggers(content)).toEqual(["pdf"]);
	});

	it("de-duplicates repeated triggers", () => {
		const content = ["---", "triggers: [pdf, pdf]", "---", "body"].join("\n");
		expect(extractTriggers(content)).toEqual(["pdf"]);
	});
});
