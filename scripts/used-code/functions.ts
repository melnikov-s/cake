import { parseSync } from "oxc-parser";

/** The code between two offsets, `end` excluded. */
interface Range {
  readonly start: number;
  readonly end: number;
}
export interface SourceFunction extends Range {
  /** An arrow function without braces has an expression as its body. */
  readonly expression: boolean;
  /** Where the first statement can go, after directives such as "use strict". */
  readonly bodyStart: number;
  readonly bodyEnd: number;
}

interface Node extends Range {
  readonly type: string;
}
const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string" &&
  "start" in value &&
  typeof value.start === "number" &&
  "end" in value &&
  typeof value.end === "number";

export function parseSource(path: string, source: string) {
  const { program, errors } = parseSync(path, source);
  if (errors.some(({ severity }) => severity === "Error"))
    throw new Error(`${path} cannot be parsed: ${errors[0]?.message}`);
  return program;
}

export function visit(node: unknown, enter: (node: Node) => void) {
  if (Array.isArray(node)) {
    for (const item of node) visit(item, enter);
    return;
  }
  if (!isNode(node)) return;
  enter(node);
  for (const [key, value] of Object.entries(node))
    if (typeof value === "object" && value !== null && key !== "parent") visit(value, enter);
}

/** Every function with a body, in the order of the source. Its index is its name in a recording. */
export function functionsIn(program: unknown): SourceFunction[] {
  const found: SourceFunction[] = [];
  visit(program, (node) => {
    if (!/^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node.type))
      return;
    const body: unknown = Reflect.get(node, "body");
    // Overloads and declarations have none.
    if (!isNode(body)) return;
    const expression = body.type !== "BlockStatement" && body.type !== "FunctionBody";
    const statements: unknown = Reflect.get(body, "body");
    const directives = Array.isArray(statements)
      ? statements.filter((item) => isNode(item) && Reflect.get(item, "directive"))
      : [];
    const last: unknown = directives.at(-1);
    found.push({
      start: node.start,
      end: node.end,
      expression,
      bodyStart: expression ? body.start : isNode(last) ? last.end : body.start + 1,
      bodyEnd: body.end,
    });
  });
  return found.sort((a, b) => a.start - b.start || b.end - a.end);
}
