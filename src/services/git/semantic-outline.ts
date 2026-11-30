import { parseSync, Visitor } from "oxc-parser";
import type { SemanticReviewFile } from "../../contracts/reviews/semantic-review";

type Declaration = {
  kind: string;
  signature: string;
  overloads?: string[];
  text: string;
  facts: Map<string, string>;
  returns: string[];
};
function declarations(path: string, source: string) {
  const parsed = parseSync(path, source);
  const symbols = new Map<string, Declaration>();
  const imports: string[] = [];
  const calls: { name: string; start: number; end: number }[] = [];
  const states: { name: string; start: number; end: number }[] = [];
  const returns: { start: number; end: number; value: string }[] = [];
  const functions: { start: number; end: number }[] = [];
  const trackFunction = (n: { start: number; end: number }) => {
    functions.push(n);
  };
  new Visitor({
    FunctionDeclaration: trackFunction,
    FunctionExpression: trackFunction,
    ArrowFunctionExpression: trackFunction,
    VariableDeclarator(d) {
      if (
        d.id.type !== "ArrayPattern" ||
        d.id.elements[0]?.type !== "Identifier" ||
        d.init?.type !== "CallExpression"
      )
        return;
      const c = d.init.callee;
      const hook =
        c.type === "Identifier"
          ? c.name
          : c.type === "MemberExpression" && c.property.type === "Identifier"
            ? c.property.name
            : "";
      if (["useState", "useReducer", "createSignal"].includes(hook))
        states.push({ name: d.id.elements[0].name, start: d.start, end: d.end });
    },
    ReturnStatement(n) {
      if (n.argument)
        returns.push({
          start: n.start,
          end: n.end,
          value: source.slice(n.argument.start, n.argument.end).replace(/\s+/g, " ").slice(0, 80),
        });
    },
    CallExpression(n) {
      const callee = n.callee;
      const name =
        callee.type === "Identifier"
          ? callee.name
          : callee.type === "MemberExpression" && callee.property.type === "Identifier"
            ? callee.property.name
            : undefined;
      if (name) calls.push({ name, start: n.start, end: n.end });
    },
  }).visit(parsed.program);
  function add(
    name: string,
    kind: string,
    start: number,
    end: number,
    bodyStart = end,
    prefix = "",
    overload = false,
  ) {
    if (kind === "component" || kind === "function")
      for (const state of states) {
        if (state.start >= start && state.end <= end)
          add(`${name}.${state.name}`, "state", state.start, state.end);
      }
    // Repeated signatures (including class overloads) describe one symbol. Keep them in declaration order.
    const previous = symbols.get(name);
    const nested = functions.filter((f) => f.start >= bodyStart && f.end <= end);
    symbols.set(name, {
      kind,
      overloads: overload
        ? [...(previous?.overloads ?? []), source.slice(start, end).trim()]
        : previous?.overloads,
      returns: returns
        .filter(
          (r) =>
            r.start >= bodyStart &&
            r.end <= end &&
            !nested.some((f) => f.start <= r.start && f.end >= r.end),
        )
        .map((r) => r.value),
      facts: new Map(
        calls
          .filter((c) => c.start >= start && c.end <= end)
          .map((c) => [c.name, source.slice(c.start, c.end)]),
      ),
      text: (previous ? previous.text + "\n" : "") + prefix + source.slice(start, end),
      signature:
        (previous ? previous.signature + "\n" : "") +
        prefix +
        source.slice(start, bodyStart).trim(),
    });
  }
  for (const item of parsed.program.body) {
    if (item.type === "ImportDeclaration") imports.push(item.source.value);
    if (item.type === "ExportNamedDeclaration" && !item.declaration) {
      for (const spec of item.specifiers) {
        const exported =
          spec.exported.type === "Identifier" ? spec.exported.name : spec.exported.value;
        const suffix = item.source
          ? ` from ${source.slice(item.source.start, item.source.end)}`
          : "";
        const statement = `export${item.exportKind === "type" ? " type" : ""} { ${source.slice(spec.start, spec.end)} }${suffix};`;
        symbols.set(`export ${exported}`, {
          kind: "export",
          signature: statement,
          text: statement,
          facts: new Map(),
          returns: [],
        });
      }
    }
    if (item.type === "ExportAllDeclaration")
      add(
        `export ${item.exported ? source.slice(item.exported.start, item.exported.end) : "*"} from ${item.source.value}`,
        "export",
        item.start,
        item.end,
      );
    const node =
      item.type === "ExportNamedDeclaration" || item.type === "ExportDefaultDeclaration"
        ? item.declaration
        : item;
    if (!node) continue;
    switch (node.type) {
      case "TSInterfaceDeclaration":
      case "TSTypeAliasDeclaration":
      case "TSEnumDeclaration":
        add(
          node.id.name,
          node.type === "TSInterfaceDeclaration"
            ? "interface"
            : node.type === "TSEnumDeclaration"
              ? "enum"
              : "type",
          item.start,
          item.end,
        );
        if (node.type === "TSInterfaceDeclaration") {
          const facts = symbols.get(node.id.name)!.facts;
          for (const m of node.body.body)
            if ("key" in m && m.key.type === "Identifier")
              facts.set(m.key.name, source.slice(m.start, m.end));
        }
        break;
      case "TSDeclareFunction":
      case "FunctionDeclaration":
        add(
          node.id?.name ?? "default",
          /^[A-Z]/.test(node.id?.name ?? "") ? "component" : "function",
          item.start,
          item.end,
          node.body?.start,
          "",
          node.type === "TSDeclareFunction",
        );
        break;
      case "VariableDeclaration":
        for (const d of node.declarations) {
          const binding =
            d.id.type === "Identifier" ? d.id.name : source.slice(d.id.start, d.id.end);
          const fn =
            d.init?.type === "ArrowFunctionExpression" || d.init?.type === "FunctionExpression"
              ? d.init
              : null;
          add(
            binding,
            fn ? (/^[A-Z]/.test(binding) ? "component" : "function") : node.kind,
            d.start,
            d.end,
            fn?.body?.start,
            source.slice(item.start, node.declarations[0]!.start),
          );
        }
        break;
      default:
        if (item.type === "ExportDefaultDeclaration")
          add("default", "export", item.start, item.end);
        break;
      case "ClassDeclaration": {
        const name = node.id?.name ?? "default";
        add(name, "class", item.start, node.body.start);
        for (const m of node.body.body) {
          if ("key" in m && m.key.type === "Identifier")
            add(
              `${name}.${m.key.name}`,
              m.type === "MethodDefinition" ? "method" : "field",
              m.start,
              m.end,
              m.type === "MethodDefinition" ? m.value.body?.start : undefined,
              "",
              m.type === "MethodDefinition" && !m.value.body,
            );
        }
        break;
      }
    }
  }
  return { symbols, imports, valid: parsed.errors.length === 0 };
}
export function semanticOutline(
  path: string,
  before: string,
  after: string,
): Pick<SemanticReviewFile, "symbols" | "imports" | "note"> {
  if (!/\.[cm]?tsx?$/i.test(path))
    return { symbols: [], imports: [], note: "Use Diff to inspect changes in this file." };
  const a = declarations(path, before),
    b = declarations(path, after);
  if (!a.valid || !b.valid)
    return {
      symbols: [],
      imports: b.imports,
      note: "TypeScript could not be parsed. Inspect the raw diff.",
    };
  const symbols = [...new Set([...b.symbols.keys(), ...a.symbols.keys()])].flatMap((name) => {
    const old = a.symbols.get(name),
      next = b.symbols.get(name);
    if (old?.text === next?.text) return [];
    const kind = (next ?? old)!.kind;
    const type = ["interface", "type", "enum"].includes(kind);
    const group = !next
      ? "Removed"
      : !old
        ? type
          ? "New interfaces & types"
          : "New declarations"
        : type
          ? "Modified interfaces & types"
          : next.signature === old.signature
            ? "Changed implementations"
            : ["function", "method", "component"].includes(kind)
              ? "Modified function signatures"
              : "Modified declarations";
    const changes: string[] = [];
    if (next && old && /^export\b/.test(old.signature) && !/^export\b/.test(next.signature))
      changes.push(`no longer exports ${name}`);
    if (next && old && !/^export\b/.test(old.signature) && /^export\b/.test(next.signature))
      changes.push(`now exports ${name}`);
    if (next && old) {
      for (const sig of old.overloads ?? [])
        if (!next.overloads?.includes(sig)) changes.push(`removes overload ${sig}`);
      for (const sig of next.overloads ?? [])
        if (!old.overloads?.includes(sig)) changes.push(`adds overload ${sig}`);
    }
    const label = type ? "member" : "call";
    for (const [key, value] of next?.facts ?? []) {
      if (!old?.facts.has(key)) changes.push(`adds ${label} ${key}`);
      else if (old.facts.get(key) !== value) changes.push(`updates ${label} ${key}`);
    }
    for (const key of old?.facts.keys() ?? [])
      if (!next?.facts.has(key)) changes.push(`removes ${label} ${key}`);
    if (next && old) {
      const added = next.returns.filter((r) => !old.returns.includes(r));
      if (added.length) changes.push(`now returns ${added[0]}`);
    }
    const summary = changes.length
      ? changes.slice(0, 3).join("; ")
      : !next
        ? `Removes the ${kind} declaration.`
        : !old
          ? `Introduces ${next.signature.split("\n")[0]?.trim().slice(0, 120)}.`
          : group === "Changed implementations"
            ? `Updates the body without changing the signature.`
            : `Revises ${next.signature.split("\n")[0]?.trim().slice(0, 120)}.`;
    return [
      {
        name,
        kind,
        group,
        summary: summary[0]!.toUpperCase() + summary.slice(1),
        before: old?.text ?? "",
        after: next?.text ?? "",
      },
    ];
  });
  return {
    symbols,
    imports: b.imports,
    note: symbols.length
      ? ""
      : "No named declaration changes. Inspect the raw diff for imports, comments or module-level edits.",
  };
}
