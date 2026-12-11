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
			"package/src/apply.ts",
			"package/src/catalog.ts",
			"package/src/command.ts",
			"package/src/config.ts",
			"package/src/index.ts",
			"package/src/lock.ts",
			"package/src/render.ts",
			"package/src/search.ts",
			"package/src/store.ts",
			"package/src/takeover.ts",
			"package/src/tracker.ts",
			"package/src/triggers.ts",
			"package/src/types.ts",
		]);
	}, 60_000);

	it("declares the pi manifest and the host packages as peers", () => {
		const pkg = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf-8")) as {
			pi?: { extensions?: string[] };
			peerDependencies?: Record<string, string>;
			dependencies?: Record<string, string>;
		};
		expect(pkg.pi?.extensions).toEqual(["./src/index.ts"]);
		expect(pkg.peerDependencies?.["@earendil-works/pi-coding-agent"]).toBe(">=1.9.0 <2.0.0");
		expect(pkg.peerDependencies?.typebox).toBeDefined();
		// host provided packages must never be bundled
		expect(pkg.dependencies ?? {}).toEqual({});
	});

	it("can be loaded by pi from an unpacked tarball", async () => {
		const directory = mkdtempSync(join(tmpdir(), "pi-skills-defer-pack-"));
		const tarball = packInto(directory);
		const extractDirectory = mkdtempSync(join(tmpdir(), "pi-skills-defer-extract-"));
		execFileSync("tar", ["-xzf", tarball, "-C", extractDirectory]);

		const packageDirectory = join(extractDirectory, "package");
		expect(existsSync(join(packageDirectory, "src", "index.ts"))).toBe(true);

		const agentDir = mkdtempSync(join(tmpdir(), "pi-skills-defer-agent-"));
		// the working directory is the unpacked package, not the project, so
		// the package cannot borrow the project's own dependency resolution
		const loaded = await discoverAndLoadExtensions([packageDirectory], packageDirectory, agentDir);
		expect(loaded.errors).toEqual([]);
		expect(loaded.extensions.length).toBe(1);
	}, 60_000);
});
