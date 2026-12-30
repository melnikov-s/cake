import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync, visitorKeys } from "oxc-parser";

const loops = new Set([
  "ForStatement",
  "WhileStatement",
  "DoWhileStatement",
  "ForOfStatement",
  "ForInStatement",
]);
const functions = new Set(["FunctionExpression", "ArrowFunctionExpression", "FunctionDeclaration"]);
const help = {
  wait: "Wait for a completion event or observable state. Drive delays with TestClock.adjust or scoped fake timers.",
  poll: "Don't spin on scheduler turns or timers. Await a Deferred, Queue, stream element or readiness assertion.",
  clock:
    "Don't assert on live elapsed time. Inject a clock, advance virtual time or await the event instead.",
};

/** No type checker. Follow timer imports and local aliases, including in shared fixtures. */
export function timingFindings(path, source) {
  const { program, errors } = parseSync(
    path,
    source,
    path.endsWith(".runtime.js") ? { sourceType: "commonjs" } : {},
  );
  if (errors.length) throw new Error(`${path}: ${errors[0].message}`);
  const lines = source.split("\n");
  const exception = /^\s*\/\/ test-time: (?:virtual|process|measurement|watchdog) — \S.{14,}$/;
  const exceptions = new Set();
  const seen = new Set();
  const findings = [];
  const names = new Map();
  const timestamps = new Set();
  const name = (node) => {
    if (!node) return "";
    if (node.type === "Identifier") return names.get(node.name) ?? node.name;
    if (node.type === "MemberExpression")
      return `${name(node.object)}.${node.property.name ?? node.property.value}`;
    if (node.type === "CallExpression" && node.callee.name === "require")
      return String(node.arguments[0]?.value).replace(/^node:/, "");
    if (node.type === "ChainExpression" || node.type === "TSAsExpression")
      return name(node.expression);
    return "";
  };
  const clock = (node) =>
    node?.type === "CallExpression" &&
    /^(?:(?:window|globalThis)\.)?(?:Date|performance)\.now$/.test(name(node.callee));
  const report = (node, kind) => {
    const line = source.slice(0, node.start).split("\n").length;
    // A reviewable exception applies to one line only, never to an entire suite or helper.
    if (exception.test(lines[line - 2] ?? "")) {
      exceptions.add(line - 1);
      return;
    }
    if (seen.has(line)) return;
    seen.add(line);
    findings.push({ path, line, kind, message: help[kind] });
  };
  function visit(node, loop = false, assertion = false, parent) {
    if (!node) return;
    if (functions.has(node.type)) {
      // Executing a Promise constructor calls its executor synchronously, including
      // the common "while (...) await new Promise(resolve => setImmediate(resolve))".
      if (parent?.type !== "NewExpression" || name(parent.callee) !== "Promise") loop = false;
      assertion = false;
    }
    if (loops.has(node.type)) loop = true;
    if (node.type === "ImportDeclaration") {
      const module = node.source.value.replace(/^node:/, "");
      for (const spec of node.specifiers) {
        if (module === "effect" || /^timers(?:\/promises)?$/.test(module))
          names.set(spec.local.name, spec.imported?.name ?? module);
        if (module === "effect/Effect" || module === "effect/Schedule")
          names.set(
            spec.local.name,
            `${module.slice(7)}${spec.imported ? `.${spec.imported.name}` : ""}`,
          );
      }
    }
    if (node.type === "VariableDeclarator" && node.id.type === "ObjectPattern") {
      const base = name(node.init);
      for (const prop of node.id.properties) {
        if (
          prop.type === "Property" &&
          prop.value.type === "Identifier" &&
          /^(Effect|Schedule|timers(?:\/promises)?|window|globalThis)$/.test(base)
        )
          names.set(prop.value.name, base + "." + prop.key.name);
      }
    }
    if (node.type === "VariableDeclarator" && node.id.type === "Identifier") {
      if (clock(node.init)) timestamps.add(node.id.name);
      const alias = name(node.init);
      if (
        alias &&
        /(?:^|\.)(setTimeout|setInterval|sleep|delay|waitForTimeout|Effect|Schedule|spaced|fixed|setImmediate|timers(?:\/promises)?|Date|performance|now)$/.test(
          alias,
        )
      )
        names.set(node.id.name, alias);
    }
    if (node.type === "CallExpression") {
      const call = name(node.callee);
      if (/^(?:expect|assert)(?:\.|$)|^\.to(?:Be|Equal)/.test(call)) assertion = true;
      if (
        (/^(?:pause|wait)$/.test(call) &&
          node.arguments[0]?.type === "Literal" &&
          typeof node.arguments[0].value === "number") ||
        /^(?:timers\/promises\.)?scheduler\.wait$/.test(call) ||
        /^(?:(?:globalThis|window|timers|timers\/promises)\.)?set(?:Timeout|Interval)$|^(?:(?:effect\.)?Effect\.)?(?:sleep|delay)$|\.waitForTimeout$/.test(
          call,
        )
      )
        report(node, loop ? "poll" : "wait");
      else if (
        /^(?:effect\.)?Schedule\.(?:spaced|fixed)$/.test(call) ||
        (loop &&
          /^(?:(?:timers(?:\/promises)?\.)?setImmediate|Promise.resolve|Effect.yieldNow|pause|tick|nextTick)$/.test(
            call,
          ))
      )
        report(node, "poll");
      else if (clock(node) && assertion) report(node, "clock");
    }
    if (
      node.type === "BinaryExpression" &&
      ["<", ">", "<=", ">="].includes(node.operator) &&
      (clock(node.left) || clock(node.right)) &&
      !assertion &&
      loop
    )
      report(node, "clock");
    if (
      node.type === "BinaryExpression" &&
      node.operator === "-" &&
      clock(node.left) &&
      node.right.type === "Identifier" &&
      (timestamps.has(node.right.name) ||
        /start|before|from|pressed|since|begin|last|opened/i.test(node.right.name)) &&
      !assertion
    )
      report(node, "clock");
    if (
      node.type === "BinaryExpression" &&
      node.operator === "-" &&
      node.left.type === "Identifier" &&
      node.right.type === "Identifier" &&
      timestamps.has(node.left.name) &&
      timestamps.has(node.right.name) &&
      (assertion || parent?.type === "VariableDeclarator")
    )
      report(node, "clock");
    if (loop && node.type === "YieldExpression" && name(node.argument) === "Effect.yieldNow")
      report(node, "poll");
    for (const key of visitorKeys[node.type] ?? []) {
      const value = node[key];
      if (Array.isArray(value)) for (const child of value) visit(child, loop, assertion, node);
      else visit(value, loop, assertion, node);
    }
  }
  visit(program);
  for (const [index, line] of lines.entries()) {
    if (exception.test(line) && !exceptions.has(index + 1))
      findings.push({
        path,
        line: index + 1,
        kind: "unused",
        message:
          "Remove this unused test-time exception or place it directly above the timing operation.",
      });
  }
  return findings.sort((a, b) => a.line - b.line);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const file of readdirSync("tests", { recursive: true })) {
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    const path = join("tests", file);
    for (const { line, message } of timingFindings(path, readFileSync(path, "utf8"))) {
      console.error(`${path}:${line}: ${message}`);
      process.exitCode = 1;
    }
  }
}
