// Type check pi/ against the types of the Pi installed on this machine.
//
// The pi packages are not installed from npm here: they come from the Pi
// install, so the check sees the same types the extensions run against. That
// path holds a version number, so tsconfig.json cannot name it. This script
// finds the path, writes a config that extends tsconfig.json and adds the
// paths, then runs tsc.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const install = join(homedir(), ".pi", "agent", "install");
const versionFile = join(install, "current-version");
const NO_PI = `Type check needs an installed Pi at ${install}; none found`;

function stop(line) {
	console.error(line);
	process.exit(1);
}

if (!existsSync(versionFile)) stop(NO_PI);
const version = readFileSync(versionFile, "utf8").trim();
const modules = join(install, "releases", version, "node_modules");
if (!version || !existsSync(modules)) stop(`Type check needs the Pi packages at ${modules}; none found`);

const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
if (!existsSync(tsc)) stop("Type check needs typescript; run npm install");

const scratch = mkdtempSync(join(tmpdir(), "pi-typecheck-"));
const config = join(scratch, "tsconfig.json");
const overrides = {
	extends: join(root, "tsconfig.json"),
	compilerOptions: {
		typeRoots: [join(modules, "@types")],
		paths: {
			"@earendil-works/*": [join(modules, "@earendil-works", "*")],
			typebox: [join(modules, "typebox")],
		},
	},
};
writeFileSync(config, `${JSON.stringify(overrides, null, 2)}\n`);

const { status } = spawnSync(process.execPath, [tsc, "-p", config], { cwd: root, stdio: "inherit" });
rmSync(scratch, { force: true, recursive: true });
process.exit(status ?? 1);
