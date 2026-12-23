import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function packInto(directory: string): string {
	execFileSync("bun", ["pm", "pack", "--destination", directory, "--quiet"], {
		cwd: projectRoot,
		stdio: "pipe",
	});
	const tarballs = readdirSync(directory).filter((name) => name.endsWith(".tgz"));
	expect(tarballs).toHaveLength(1);
	return join(directory, tarballs[0] as string);
}

describe("packaging", () => {
	it("ships exactly the files pi needs and nothing else", () => {
		const directory = mkdtempSync(join(tmpdir(), "pi-skills-defer-pack-"));
		const tarball = packInto(directory);

		const listing = execFileSync("tar", ["-tzf", tarball], { encoding: "utf-8" })
			.split("\n")
			.filter(Boolean)
			.sort();

		expect(listing).toEqual([
			"package/CHANGELOG.md",
			"package/LICENSE",
			"package/README.md",
			"package/package.json",
			"package/src/README.md",
			"package/src/apply.ts",
			"package/src/atomic.ts",
			"package/src/catalog.ts",
			"package/src/command.ts",
			"package/src/config-schema.ts",
			"package/src/config.ts",
			"package/src/guide.ts",
			"package/src/index.ts",
			"package/src/lock.ts",
			"package/src/pipeline.ts",
			"package/src/render.ts",
			"package/src/search.ts",
			"package/src/semantic.ts",
			"package/src/settings-ui.ts",
			"package/src/settings.ts",
			"package/src/skills-ui.ts",
			"package/src/store.ts",
			"package/src/takeover.ts",
			"package/src/tracker.ts",
			"package/src/triggers.ts",
			"package/src/types.ts",
			"package/src/update.ts",
		]);
	}, 60_000);

	it("declares the pi manifest and the host packages as peers", () => {
		const pkg = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf-8")) as {
			pi?: { extensions?: string[] };
			peerDependencies?: Record<string, string>;
			dependencies?: Record<string, string>;
			optionalDependencies?: Record<string, string>;
		};
		expect(pkg.pi?.extensions).toEqual(["./src/index.ts"]);
		expect(pkg.peerDependencies?.["@earendil-works/pi-agent-core"]).toBe("*");
		expect(pkg.peerDependencies?.["@earendil-works/pi-ai"]).toBe("*");
		expect(pkg.peerDependencies?.["@earendil-works/pi-coding-agent"]).toBe("*");
		expect(pkg.peerDependencies?.["@earendil-works/pi-tui"]).toBe("*");
		expect(pkg.peerDependencies?.typebox).toBe("*");
		// host provided packages must never be bundled
		expect(pkg.dependencies ?? {}).toEqual({});
		expect(pkg.optionalDependencies).toEqual({ "pi-skills-defer-model": "0.1.0-alpha" });
	});

	it("installs into a clean project and loads from node_modules", async () => {
		const packDirectory = mkdtempSync(join(tmpdir(), "pi-skills-defer-pack-"));
		const tarball = packInto(packDirectory);

		const consumer = mkdtempSync(join(tmpdir(), "pi-skills-defer-consumer-"));
		execFileSync("bun", ["init", "-y"], { cwd: consumer, stdio: "pipe" });
		execFileSync("bun", ["add", tarball], { cwd: consumer, stdio: "pipe" });

		const packageDirectory = join(consumer, "node_modules", "pi-skills-defer");
		expect(existsSync(join(packageDirectory, "src", "index.ts"))).toBe(true);

		const agentDir = mkdtempSync(join(tmpdir(), "pi-skills-defer-agent-"));
		// The working directory is the consumer project, not the repository, so
		// the package cannot borrow the project's own dependency resolution.
		const loaded = await discoverAndLoadExtensions([packageDirectory], consumer, agentDir);
		expect(loaded.errors).toEqual([]);
		expect(loaded.extensions.length).toBe(1);
	}, 120_000);
});
