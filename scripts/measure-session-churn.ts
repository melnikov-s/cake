import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { cpus, release, tmpdir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  compareChurn,
  summarizeChurn,
  type ChurnRun,
  type ChurnSummary,
} from "./performance/session-churn.ts";

const root = resolve(import.meta.dirname, "..");
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
const pnpm = (cwd: string, args: string[], env = process.env) =>
  execFileSync("pnpm", args, { cwd, env, stdio: "inherit" });
const save = <T>(path: string, data: T) =>
  writeFile(path, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
const version = async (name: string): Promise<string> =>
  JSON.parse(await readFile(join(root, "node_modules", name, "package.json"), "utf8")).version;

async function main() {
  const { values } = parseArgs({
    options: {
      baseline: { type: "string" },
      output: { type: "string" },
      laps: { type: "string" },
      sessions: { type: "string" },
      smoke: { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(
      "pnpm measure:session-churn [--baseline REV] [--smoke] [--sessions N] [--laps N] [--output NEW_DIR]\nWithout a baseline: one collection. With a baseline: four fresh launches (ABBA).\n32 sessions, 1 warm-up + 3 measured laps by default. Smoke: 4 sessions, 1 + 2 laps. Non-gating.",
    );
    return;
  }
  const sessions = Number(values.sessions ?? (values.smoke ? 4 : 32));
  if (!Number.isSafeInteger(sessions) || sessions < 4 || sessions > 120)
    throw new Error("--sessions must be an integer from 4 to 120");
  const measuredLaps = Number(values.laps ?? (values.smoke ? 2 : 3));
  if (!Number.isSafeInteger(measuredLaps) || measuredLaps < 1 || measuredLaps > 20)
    throw new Error("--laps must be an integer from 1 to 20 (not counting warm-up)");
  const candidate = {
    revision: git("rev-parse", "HEAD").trim(),
    dirty: Boolean(git("status", "--porcelain").trim()),
  };
  const baseline =
    values.baseline === undefined
      ? undefined
      : git("rev-parse", "--verify", "--end-of-options", `${values.baseline}^{commit}`).trim();
  if (
    baseline &&
    git("show", `${baseline}:pnpm-lock.yaml`) !==
      (await readFile(join(root, "pnpm-lock.yaml"), "utf8"))
  ) {
    throw new Error(
      "Different pnpm-lock.yaml: this comparison requires identical locked dependencies (including Electron).",
    );
  }
  const order = baseline
    ? (["control", "candidate", "candidate", "control"] as const)
    : (["candidate"] as const);
  const manifest = {
    workloadVersion: "session-churn-v2",
    createdAt: new Date().toISOString(),
    candidate,
    baseline: baseline ?? null,
    order,
    smoke: values.smoke,
    sessions,
    measuredLaps,
    warmupLaps: 1,
    idleMs: 1000,
    environment: {
      platform: process.platform,
      os: release(),
      arch: process.arch,
      cpu: cpus()[0]?.model,
      cores: cpus().length,
      ramBytes: totalmem(),
      node: process.version,
      electron: await version("electron"),
      playwright: await version("@playwright/test"),
      window: "hidden",
      tracing: false,
    },
  };
  const output = resolve(
    values.output ?? join(root, ".performance-captures", "session-churn", String(Date.now())),
  );
  await mkdir(dirname(output), { recursive: true });
  await mkdir(output); // Never empty or overwrite a previous measurement.
  await save(join(output, "manifest.json"), manifest);
  console.log(
    `Non-gating ${values.smoke ? "harness smoke" : "session churn"}: ${sessions} switches/lap, 1 warm-up + ${measuredLaps} measured laps per launch. Evidence: ${output}`,
  );

  let exported: string | undefined;
  try {
    if (baseline && (candidate.dirty || baseline !== candidate.revision)) {
      exported = await mkdtemp(join(tmpdir(), "cake-churn-control-"));
      const archive = join(exported, "source.tar");
      execFileSync("git", ["archive", "--format=tar", `--output=${archive}`, baseline], {
        cwd: root,
      });
      execFileSync("tar", ["-xf", archive, "-C", exported]);
      await rm(archive);
      await symlink(join(root, "node_modules"), join(exported, "node_modules"), "dir");
      pnpm(exported, ["build:slim"]);
    }
    pnpm(root, ["build:slim"]);
    const runs: { variant: "candidate" | "control"; rawFile: string; summary: ChurnSummary }[] = [];
    for (const [index, variant] of order.entries()) {
      const label = `${index + 1}-${variant}`;
      const rawFile = `${label}.json`;
      pnpm(
        root,
        [
          "test:electron:run",
          "--config",
          "playwright.churn.config.ts",
          `--output=${join(output, "evidence", label)}`,
        ],
        {
          ...process.env,
          CAKE_CHURN_APP: variant === "control" ? (exported ?? root) : root,
          CAKE_CHURN_SESSIONS: String(sessions),
          CAKE_CHURN_LAPS: String(measuredLaps),
          CAKE_CHURN_OUTPUT: join(output, rawFile),
        },
      );
      const raw: ChurnRun = JSON.parse(await readFile(join(output, rawFile), "utf8"));
      const summary = summarizeChurn(raw, sessions, measuredLaps);
      runs.push({ variant, rawFile, summary });
      console.log(
        `${label}: ${summary.latency.switchMs.count} measured switches, p95 ${summary.latency.switchMs.p95.toFixed(1)} ms; input p95 ${summary.latency.inputMs.p95.toFixed(1)} ms`,
      );
      const { distinct } = summary;
      console.log(
        `${label}: ${distinct.MiBPerSession.toFixed(2)} MiB of renderer heap per distinct session opened, ${distinct.laterMiBPerSession.toFixed(2)} MiB over the second half`,
      );
      if (!baseline) {
        console.table(distinct.rendererHeapMiB);
        console.table(
          summary.laps.map((lap) => ({
            switches: lap.switchesSinceStart,
            warmup: lap.warmup,
            switchP95Ms: lap.latency.switchMs.p95,
            inputP95Ms: lap.latency.inputMs.p95,
            ...lap.idleMiB,
          })),
        );
        console.table(summary.memory);
      }
    }
    const comparison = baseline
      ? compareChurn([runs[0]!.summary, runs[3]!.summary], [runs[1]!.summary, runs[2]!.summary])
      : undefined;
    await save(join(output, "summary.json"), { ...manifest, runs, comparison });
    if (comparison) {
      console.log(
        "ABBA comparison. Delta = candidate minus control. Repeat spread is descriptive, not a confidence interval.",
      );
      console.table(
        comparison.map(({ metric, a1, a2, b1, b2, delta, repeatSpread, reading }) => ({
          metric,
          a1: a1.toFixed(2),
          a2: a2.toFixed(2),
          b1: b1.toFixed(2),
          b2: b2.toFixed(2),
          delta: delta.toFixed(2),
          repeatSpread: repeatSpread.toFixed(2),
          reading,
        })),
      );
    }
    console.log(`Full results: ${join(output, "summary.json")}`);
  } finally {
    if (exported) await rm(exported, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
