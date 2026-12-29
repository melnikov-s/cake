import { functionsIn, parseSource, visit, type SourceFunction } from "./functions.ts";

/** Lines that a diff replaces, counted from 1. Without lines, the place is after `start`. */
export interface Hunk {
  readonly from: { readonly start: number; readonly count: number };
  readonly to: { readonly start: number; readonly count: number };
}

/** Reads `git diff -U0` of one file. */
export function hunksOf(diff: string): Hunk[] {
  return [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map(
    ([, start, count = "1", toStart, toCount = "1"]) => ({
      from: { start: Number(start), count: Number(count) },
      to: { start: Number(toStart), count: Number(toCount) },
    }),
  );
}

/** Where an old line is after the diff. Undefined if the diff replaced it. */
export function lineAfter(line: number, hunks: readonly Hunk[]) {
  let shift = 0;
  for (const { from, to } of hunks) {
    const first = from.count === 0 ? from.start + 1 : from.start;
    if (line < first) break;
    if (line < first + from.count) return undefined;
    shift += to.count - from.count;
  }
  return line + shift;
}

interface Statement {
  /** What it declares. An import declares its local names. */
  readonly names: readonly string[];
  /** Its text without functions, comments and layout. Equal text means only functions changed. */
  readonly text: string;
  readonly start: number;
  readonly end: number;
}
export interface Import {
  readonly module: string;
  /** The name in the other module: `default`, or `*` for the whole module. */
  readonly imported: string;
  /** Undefined for `export … from`. */
  readonly local: string | undefined;
  readonly exported: string | undefined;
}

interface Load {
  readonly module: string;
  readonly at: number;
  /** `new URL(…, import.meta.url)` names a program or an asset. `import()` does not. */
  readonly url: boolean;
}

type AnyNode = { readonly type: string; readonly start: number; readonly end: number };
const get = (node: unknown, ...path: string[]) =>
  path.reduce<unknown>(
    (value, key) =>
      typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined,
    node,
  );
const list = (value: unknown): AnyNode[] =>
  Array.isArray(value) ? value.filter((item) => item !== null) : [];
const nameOf = (node: unknown) => {
  const name = get(node, "name") ?? get(node, "value");
  return typeof name === "string" ? name : undefined;
};
const functionType =
  /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|MethodDefinition)$/;
const typeOnly = /^TS(InterfaceDeclaration|TypeAliasDeclaration)$/;

/** A source file, split into what a change can touch: its functions and its top-level statements. */
export class SourceCode {
  readonly functions: readonly SourceFunction[];
  readonly statements: readonly Statement[] = [];
  readonly imports: readonly Import[];
  /** `export { local as exported }`. Anything else is exported under its own name. */
  readonly renamed = new Map<string, string[]>();
  /** Modules that a function loads when it runs. */
  readonly loads: readonly Load[];
  readonly path: string;
  readonly source: string;
  private readonly lineStarts: number[] = [0];
  /** The function around each function, or -1. */
  private readonly parents: number[] = [];
  private words: Map<string, number[]> | undefined;

  constructor(path: string, source: string) {
    this.path = path;
    this.source = source;
    for (let at = source.indexOf("\n"); at !== -1; at = source.indexOf("\n", at + 1))
      this.lineStarts.push(at + 1);
    const statements: Statement[] = [];
    const imports: Import[] = [];
    const loads: Load[] = [];
    const program = parseSource(path, source);
    this.functions = functionsIn(program);
    const open: number[] = [];
    for (const [index, { start }] of this.functions.entries()) {
      while (open.length > 0 && this.functions[open.at(-1)!]!.end <= start) open.pop();
      this.parents.push(open.at(-1) ?? -1);
      open.push(index);
    }
    for (const statement of list(program.body)) {
      const declaration = get(statement, "declaration");
      const inner = declaration ? list([declaration])[0]! : statement;
      if (typeOnly.test(inner.type) || get(statement, "importKind") === "type") continue;
      const module = get(statement, "source", "value");
      if (typeof module === "string") {
        const specifiers = list(get(statement, "specifiers")).filter(
          (item) => get(item, "importKind") !== "type" && get(item, "exportKind") !== "type",
        );
        const isImport = statement.type === "ImportDeclaration";
        if (statement.type === "ExportAllDeclaration")
          imports.push({ module, imported: "*", local: undefined, exported: "*" });
        for (const item of specifiers) {
          const local = nameOf(get(item, "local"));
          const imported = isImport
            ? item.type === "ImportDefaultSpecifier"
              ? "default"
              : (nameOf(get(item, "imported")) ?? "*")
            : (local ?? "*");
          const exported = isImport ? undefined : nameOf(get(item, "exported"));
          imports.push({ module, imported, local: isImport ? local : undefined, exported });
          statements.push({
            names: [(isImport ? local : exported) ?? ""],
            text: `${imported} from ${module}`,
            start: statement.start,
            end: statement.end,
          });
        }
        // Loaded for what it does, such as a stylesheet.
        if (isImport && list(get(statement, "specifiers")).length === 0) {
          imports.push({ module, imported: "", local: undefined, exported: undefined });
          statements.push({
            names: [],
            text: `import ${module}`,
            start: statement.start,
            end: statement.end,
          });
        }
        continue;
      }
      const names: string[] = [];
      if (get(inner, "id")) names.push(nameOf(get(inner, "id")) ?? "");
      for (const item of list(get(inner, "declarations")))
        visit(get(item, "id"), (node) => {
          if (node.type === "Identifier") names.push(nameOf(node) ?? "");
        });
      if (statement.type === "ExportDefaultDeclaration") names.push("default");
      const specifiers = list(get(statement, "specifiers"));
      for (const item of specifiers) {
        const local = nameOf(get(item, "local")) ?? "";
        const exported = nameOf(get(item, "exported")) ?? "";
        this.renamed.set(local, [...(this.renamed.get(local) ?? []), exported]);
      }
      if (specifiers.length > 0) continue;
      statements.push({
        names: names.filter(Boolean),
        text: this.textWithoutFunctions(inner),
        start: statement.start,
        end: statement.end,
      });
    }
    visit(program, (node) => {
      const module = get(node, "source", "value");
      if (node.type === "ImportExpression" && typeof module === "string")
        loads.push({ module, at: node.start, url: false });
      // `new Worker(new URL("./worker.ts", import.meta.url))`
      const url = get(node, "arguments", "0", "value");
      if (
        node.type === "NewExpression" &&
        nameOf(get(node, "callee")) === "URL" &&
        typeof url === "string"
      )
        loads.push({ module: url, at: node.start, url: true });
    });
    this.statements = statements;
    this.imports = imports;
    this.loads = loads;
  }

  private textWithoutFunctions(statement: AnyNode) {
    const left: { start: number; end: number }[] = [];
    visit(statement, (node) => {
      if (functionType.test(node.type) || /^TS(TypeAnnotation|TypeParameter)/.test(node.type))
        left.push({ start: node.start, end: node.end });
    });
    left.sort((a, b) => a.start - b.start || b.end - a.end);
    let text = "";
    let from = statement.start;
    for (const { start, end } of left) {
      if (start < from) continue;
      text += `${this.source.slice(from, start)}ƒ`;
      from = end;
    }
    return (text + this.source.slice(from, statement.end))
      .replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "$1")
      .replace(/[\s;,]+/g, "")
      .replace(/ƒ+/g, "ƒ");
  }

  lineOf(offset: number) {
    let low = 0;
    let high = this.lineStarts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (this.lineStarts[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  }
  lines(start: number, count: number) {
    return this.source.slice(this.lineStarts[start - 1] ?? 0, this.lineStarts[start + count - 1]);
  }

  /** The innermost function around an offset. */
  functionAt(offset: number) {
    let low = 0;
    let high = this.functions.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.functions[middle]!.start <= offset) low = middle + 1;
      else high = middle;
    }
    for (let index = low - 1; index >= 0; index = this.parents[index]!)
      if (offset < this.functions[index]!.end) return index;
    return -1;
  }
  statementAt(offset: number) {
    return this.statements.find(({ start, end }) => start <= offset && offset < end);
  }

  /** The functions whose code is in these lines: those that begin or end there, and the one around. */
  functionsInLines({ start, count }: Hunk["from"]) {
    const found = new Set<number>();
    const [first, last] = count === 0 ? [start, start + 1] : [start, start + count - 1];
    let around = -1;
    for (const [index, item] of this.functions.entries()) {
      const begins = this.lineOf(item.start);
      const ends = this.lineOf(item.end - 1);
      if (begins <= first && ends >= last) around = index;
      if (count > 0 && ((begins >= first && begins <= last) || (ends >= first && ends <= last)))
        found.add(index);
    }
    if (around >= 0) found.add(around);
    return [...found];
  }

  /** Where the code mentions a name: in which functions, and in which statements outside of them. */
  mentions(name: string) {
    const functions = new Set<number>();
    const statements = new Set<Statement>();
    if (!this.words) {
      this.words = new Map();
      for (const { 0: word, index } of this.source.matchAll(/[A-Za-z_$][\w$]*/g)) {
        const places = this.words.get(word);
        if (places) places.push(index);
        else this.words.set(word, [index]);
      }
    }
    // `name` can be `module.member`.
    const [word = ""] = name.split(".", 1);
    for (const index of this.words.get(word) ?? []) {
      if (word !== name && !this.source.startsWith(name, index)) continue;
      const inside = this.functionAt(index);
      if (inside >= 0) functions.add(inside);
      else {
        const statement = this.statementAt(index);
        if (statement && !statement.names.includes(name)) statements.add(statement);
      }
    }
    return { functions, statements };
  }
}

const comment = /^\s*(\/\/.*|\/\*.*|\*.*|\{\/\*.*\*\/\})?\s*$/;

/** What differs between two versions of a file, in terms of the old one. */
export function changedCode(before: SourceCode, after: SourceCode, hunks: readonly Hunk[]) {
  const functions = new Set<number>();
  for (const { from, to } of hunks) {
    const lines = `${from.count ? before.lines(from.start, from.count) : ""}\n${to.count ? after.lines(to.start, to.count) : ""}`;
    if (lines.split("\n").every((line) => comment.test(line))) continue;
    for (const index of before.functionsInLines(from)) functions.add(index);
  }
  // A new name matters only to code that now uses it, and a removed one to code that did. Both have
  // changed themselves.
  const textOf = (code: SourceCode) => {
    const texts = new Map<string, string>();
    for (const { names, text } of code.statements) for (const name of names) texts.set(name, text);
    return texts;
  };
  const old = textOf(before);
  const names = [...textOf(after)]
    .filter(([name, text]) => old.has(name) && old.get(name) !== text)
    .map(([name]) => name);
  const effects = ({ statements }: SourceCode) =>
    statements
      .filter(({ names }) => names.length === 0)
      .map(({ text }) => text)
      .join("\n");
  return { functions: [...functions], names, effects: effects(before) !== effects(after) };
}
