import { copyFile, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";

const root = resolve(import.meta.dirname, "../../..");

test("the supported Oxlint pipeline enables every shipped r-state-tree rule at error severity", async () => {
  const shipped = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { rules } from "r-state-tree/lint";
    import config from "./oxlint.config.ts";
    console.log(JSON.stringify(Object.keys(rules).map(name => {
      const setting = config.rules["r-state-tree/" + name];
      return [name, Array.isArray(setting) ? setting[0] : setting];
    })));
  `,
    ],
    { cwd: root, encoding: "utf8" },
  );
  expect(shipped.status, shipped.stderr).toBe(0);
  const rules: Array<[string, string]> = JSON.parse(shipped.stdout);
  expect(rules).toHaveLength(22);
  for (const [, severity] of rules) expect(severity).toBe("error");
  const temporary = await mkdtemp(join(tmpdir(), "cake-rst-lint-"));
  try {
    // Keep the intentional errors out of Cake's typecheck. Project-backed lint
    // resolves the same tsconfig and packages in this miniature checkout.
    await symlink(join(root, "node_modules"), join(temporary, "node_modules"), "junction");
    for (const file of ["tsconfig.json", "tsconfig.oxlint.json"])
      await copyFile(join(root, file), join(temporary, file));
    await writeFile(
      join(temporary, "worker.ts"),
      `
import { Store } from "r-state-tree";
export class Worker extends Store { running = false; }
`,
    );
    const fixture = join(temporary, "fixture.ts");
    await writeFile(
      fixture,
      `
import { Model, Store, child, createStore, modelRef, mount, observable, reaction } from "r-state-tree";
import { RpcClient } from "effect/rpc";
import { Worker } from "./worker";

export class RecordModel extends Model {
  saved = new Set();
  @modelRef owner;
}
export class Example extends Store<{ title: string }> {
  plain = [];
  wrapped = observable([]);
  @child get worker() { return createStore(Worker); }
  get invalid() { this.plain.push(1); return this.plain; }
  @child get invalidChild() { return 42; }
  @child get duplicates() {
    return [createStore(Worker, {key: "a"}), createStore(Worker, {key: "a"})];
  }
  @child get unkeyed() { return [1, 2].map(() => createStore(Worker)); }
  run() {
    this.plain.push(1);
    this.wrapped = [];
    void this.worker;
    this.props.title = "new";
    this.props = {title: "changed"};
    this.effect(async () => {});
    return { _tag: "Request", payload: {} };
  }
}
export class Derived extends Worker {}
export const invalidConstruction = new Worker();
export const descriptorRead = createStore(Worker).running;
mount(createStore(Worker));
reaction(() => 1, () => {});
setInterval(async () => {}, 1000);
export const transport = RpcClient;
`,
    );
    const result = spawnSync(
      join(root, "node_modules/.bin/oxlint"),
      ["--config", join(root, "oxlint.config.ts"), "--threads=1", "--format", "json", "fixture.ts"],
      { cwd: temporary, encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(1);
    const diagnostics = JSON.parse(result.stdout).diagnostics;
    const errors = diagnostics
      .filter((diagnostic: { severity: string }) => diagnostic.severity === "error")
      .map((diagnostic: { code: string }) => diagnostic.code);
    expect(errors, result.stdout).toEqual(
      expect.arrayContaining(rules.map(([rule]) => `r-state-tree(${rule})`)),
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
