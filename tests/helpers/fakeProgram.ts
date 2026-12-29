import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { basename, dirname, join } from "node:path";

/**
 * This test's own Node. Read once, because some tests start Cake with `process.execPath` set to
 * Electron. A fake would then open the Electron app, which cannot start on Linux without a display.
 */
export const node = process.execPath;

/**
 * Writes `executable`, which runs the fake program `source`, and returns the script it starts.
 * That is a copy without types: tests start fakes hundreds of times, and Node would spend two
 * thirds of every start removing the types again.
 */
export function installFakeProgram(executable: string, source: string, exports = "") {
  const program = join(dirname(executable), `${basename(source, ".ts")}.mjs`);
  writeFileSync(program, stripTypeScriptTypes(readFileSync(source, "utf8")));
  writeFileSync(executable, `#!/bin/sh\n${exports}exec "${node}" "${program}" "$@"\n`);
  chmodSync(executable, 0o755);
  return program;
}
