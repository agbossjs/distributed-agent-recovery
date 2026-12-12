#!/usr/bin/env node
/* global console, process */
/**
 * Installs the 0.1.2 release candidate of the core and the CLI from tarballs packed at the commit
 * `.agboss-version.json` pins, until 0.1.2 is on npm. The tarballs are packed the way agboss-examples
 * packs them (`npm run pack:framework` there, `AGBOSS_REPO_DIR` = a checkout of the pinned commit);
 * name its `.packed` directory in `AGBOSS_PACKED_DIR` (default `../agboss-examples/.packed`).
 *
 * `package.json` carries the tarball paths only for the install and is restored after, so a local path
 * is never committed; no lockfile is written.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKED = resolve(process.env["AGBOSS_PACKED_DIR"] ?? join(ROOT, "..", "agboss-examples", ".packed"));
const manifestPath = join(PACKED, "manifest.json");
if (!existsSync(manifestPath)) {
  console.error(`[install-packed] ${manifestPath} not found: pack the framework first (see this script's header).`);
  process.exit(1);
}
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const pin = JSON.parse(readFileSync(join(ROOT, ".agboss-version.json"), "utf8"));
if (manifest.sourceCommit !== pin.frameworkSha) {
  console.error(`[install-packed] the tarballs are packed at ${manifest.sourceCommit}; .agboss-version.json pins ${pin.frameworkSha}.`);
  process.exit(1);
}
const core = `file:${join(PACKED, manifest.packages.agboss.filename)}`;
const cli = `file:${join(PACKED, manifest.packages.agbossCli.filename)}`;

const packagePath = join(ROOT, "package.json");
const original = readFileSync(packagePath, "utf8");
const packed = JSON.parse(original);
packed.dependencies["@agboss/core"] = core;
packed.devDependencies["@agboss/cli"] = cli;
packed.overrides = { ...packed.overrides, "@agboss/core": core, "@agboss/cli": cli };
try {
  writeFileSync(packagePath, `${JSON.stringify(packed, null, 2)}\n`);
  execFileSync("npm", ["install", "--no-package-lock", "--no-audit", "--no-fund"], { cwd: ROOT, stdio: "inherit" });
} finally {
  writeFileSync(packagePath, original);
}
