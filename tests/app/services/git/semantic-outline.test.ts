import { expect, it } from "vitest";
import { semanticOutline } from "../../../../src/services/git/semantic-outline";
const outline = (before: string, after: string) => semanticOutline("api.ts", before, after).symbols;
it("reports export-only changes on each exported binding without including sibling values", () => {
  const decl = "const first = 1, second = 2;";
  const result = outline(`export ${decl}`, decl);
  expect(result.map((s) => s.summary)).toEqual([
    "No longer exports first",
    "No longer exports second",
  ]);
  expect(result[1]?.before).toBe("export const second = 2");
});
it("reports removed exports on destructured bindings", () => {
  const source = "const {foo: local} = values;";
  expect(outline(`export ${source}`, source)[0]?.summary).toContain("No longer exports");
});
it("tracks removed named, type, wildcard and default re-exports even if the local declaration stays", () => {
  const retained = "const local=1;";
  const result = outline(
    `${retained} export {local as publicValue};export type {User} from "./types"; export * from "./more"; export default local;`,
    retained,
  );
  expect(result.map((s) => [s.name, s.group])).toEqual([
    ["export publicValue", "Removed"],
    ["export User", "Removed"],
    ["export * from ./more", "Removed"],
    ["default", "Removed"],
  ]);
});
it.each([
  [
    "function",
    "export function read(x:string):string;\nexport function read(x:number):number;\nexport function read(x:unknown){ return x; }",
    "read",
  ],
  [
    "method",
    "class Parser {read(x:string):string;\nread(x:number):number;\nread(x:unknown){ return x; }}",
    "Parser.read",
  ],
])("shows a changed non-final %s overload with unchanged implementation", (_kind, before, name) => {
  const result = outline(before, before.replaceAll("number", "boolean"));
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ name, group: "Modified function signatures" });
  expect(result[0]?.summary).toMatch(/Removes overload .*x:number.*adds overload .*x:boolean/);
  expect(result[0]?.before).toContain("x:number");
  expect(result[0]?.after).toContain("x:boolean");
});
it("does not present a nested return as the enclosing function result", () => {
  const before = "function outer(){ const inner=()=>{ return 1; }; return true; }";
  expect(outline(before, before.replace("1", "2"))[0]?.summary).toBe(
    "Updates the body without changing the signature.",
  );
  expect(outline(before, before.replace("true", "false"))[0]?.summary).toBe("Now returns false");
});
