import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { tsrsVersion } from "../../scripts/typecheck.ts";

// `pnpm typecheck` runs tsrs. The editor uses `tsc`, and `pnpm typecheck --compare` compares the two.
const compilers = { tsrs: ["effect-tsgo", `tsrs@${tsrsVersion}`], tsc: ["tsc"] };

for (const [name, [command, ...args]] of Object.entries(compilers))
  test(`workspace ${name} accepts yielded Effects and rejects Effect errors and warnings`, (t) => {
    const root = mkdtempSync(resolve(".workflow-node-test-effect-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, "src/domain"), { recursive: true });
    const source = join(root, "src/domain/program.ts");
    const project = join(root, "tsconfig.json");
    writeFileSync(
      project,
      JSON.stringify({
        extends: resolve("tsconfig.json"),
        // Resolve the production overrides against this fixture’s own src directory.
        compilerOptions: {
          plugins: JSON.parse(readFileSync("tsconfig.json", "utf8")).compilerOptions.plugins,
        },
        include: ["src/domain/program.ts"],
      }),
    );
    const check = () => {
      const result = spawnSync(
        resolve("node_modules/.bin", command),
        [...args, "-p", project, "--pretty", "false"],
        {
          encoding: "utf8",
          timeout: 30_000,
        },
      );
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      return { status: result.status, output: result.stdout + result.stderr };
    };

    writeFileSync(
      source,
      'import { Effect } from "effect";\nexport const program = Effect.gen(function* () { yield* Effect.log("executed"); });\n',
    );
    const valid = check();
    assert.equal(valid.status, 0, valid.output);

    writeFileSync(source, 'import { Effect } from "effect";\nEffect.log("never executed");\n');
    const invalid = check();
    assert.equal(invalid.status, 2, invalid.output);
    assert.match(invalid.output, /error TS\d+:.*floatingEffect/);

    writeFileSync(
      source,
      'import { Effect } from "effect";\nexport const program = Effect.fail(new Error("untyped"));\n',
    );
    const warning = check();
    assert.notEqual(warning.status, 0, warning.output);
    assert.match(warning.output, /warning TS\d+:.*globalErrorInEffectFailure/);

    writeFileSync(
      source,
      `import { Effect } from "effect";
export const env = Effect.gen(function* () { const path=process.env.PATH; return path; });
declare const broad: Effect.Effect<number, unknown>;
export const program = Effect.gen(function* () {yield* broad;yield* Effect.promise(()=>Effect.runPromise(Effect.void))});
export const fetchRecord = (id: number) => Effect.gen(function* () { yield* Effect.log("fetch"); return id; });
export const recovered = Effect.void.pipe(Effect.catch(() => Effect.void));`,
    );
    const production = check();
    for (const rule of [
      "effectFnOpportunity",
      "processEnvInEffect",
      "runEffectInsideEffect",
      "catchUnfailableEffect",
      "anyUnknownInErrorContext",
    ]) {
      assert.match(production.output, new RegExp("error TS\\d+:.*" + rule, "s"), production.output);
    }
  });
