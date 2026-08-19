/**
 * Creates a clean production browser directory from checked-in static assets.
 * The build contains no generated secrets or machine-specific configuration.
 */

import { cp, mkdir, rm, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const source = resolve(projectRoot, "public");
const destination = resolve(projectRoot, "dist");

/** Build and verify the production browser directory. */
async function main() {
  await rm(destination, { recursive: true, force: true });
  await mkdir(destination, { recursive: true });
  await cp(source, destination, { recursive: true });
  for (const name of ["index.html", "styles.css", "app.js", "supervisor-game.js"]) {
    const metadata = await stat(resolve(destination, name));
    if (!metadata.isFile() || metadata.size === 0) throw new Error(`BUILD_INVALID: dist/${name} is missing or empty.`);
  }
  process.stdout.write("Built the production browser assets, including Supervisor Sprint.\n");
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : "BUILD_FAILED"}\n`);
  process.exitCode = 1;
});
