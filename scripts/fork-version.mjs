// Next fork release version: `<package.json version>-fork.N` (plan 041).
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function nextForkVersion(base, tags) {
	if (typeof base !== "string" || !/^\d+\.\d+\.\d+$/.test(base)) {
		throw new Error(`fork-version: base version must be plain x.y.z, got ${base}`);
	}
	const escaped = base.replace(/\./g, "\\.");
	const pattern = new RegExp(`^v${escaped}-fork\\.(\\d+)$`);
	let max = 0;
	for (const tag of tags) {
		const match = pattern.exec(tag);
		if (match) max = Math.max(max, Number.parseInt(match[1], 10));
	}
	return `${base}-fork.${max + 1}`;
}

function main() {
	const releasesPath = process.argv[2];
	if (!releasesPath) {
		console.error("usage: node scripts/fork-version.mjs <releases.json>");
		process.exit(1);
	}
	try {
		const pages = JSON.parse(readFileSync(releasesPath, "utf8"));
		const tags = pages.flat().map((release) => release.tag_name);
		const { version } = JSON.parse(readFileSync("./package.json", "utf8"));
		process.stdout.write(`${nextForkVersion(version, tags)}\n`);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
	main();
}
