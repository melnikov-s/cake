import { Predicate, Schema } from "effect";

/**
 * What Cake may write down about an error. Messages can quote chat text, paths, commands and
 * credentials, so they are never kept: only names, codes and places in Cake's own code are.
 */
const identifier = (maximum: number) =>
  Schema.String.check(Schema.isMaxLength(maximum), Schema.isPattern(/^[A-Za-z_$][\w$.:-]*$/));

/** A place in Cake's built or source files, with the function's name when it has one. */
export const codeLocation =
  /^(?:[\w$.<>#]{1,80} )?(?:(?:out|assets|src|node_modules)\/[\w@./+-]{1,200}|node:[\w/]{1,60}):\d{1,7}:\d{1,7}$/;
const CodeLocation = Schema.String.check(Schema.isPattern(codeLocation));

const errorFields = {
  type: identifier(80),
  /** A system code such as ENOSPC, or a platform reason such as PermissionDenied. */
  code: Schema.optionalKey(identifier(40)),
  /** The step Cake's own error names. */
  operation: Schema.optionalKey(identifier(80)),
  /** One of the fixed texts below, never the message itself. */
  hint: Schema.optionalKey(
    Schema.String.check(Schema.makeFilter((text) => hints.some(([, hint]) => hint === text))),
  ),
  at: Schema.optionalKey(Schema.Array(CodeLocation).check(Schema.isMaxLength(8))),
};

export const SafeError = Schema.Struct({
  ...errorFields,
  cause: Schema.optionalKey(Schema.Struct(errorFields)),
});
export interface SafeError extends Schema.Schema.Type<typeof SafeError> {}

const MAX_LOCATIONS = 6;
const isIdentifier = (value: unknown, maximum = 80): value is string =>
  Predicate.isString(value) && value.length <= maximum && /^[A-Za-z_$][\w$.:-]*$/.test(value);

/** Engine messages that carry no data once their variable part is left out. */
const hints: readonly (readonly [RegExp, string])[] = [
  [/^Cannot (?:read|set) propert(?:y|ies) of (?:undefined|null)/, "property of undefined or null"],
  [/^(?:undefined|null) is not an object/, "property of undefined or null"],
  [/ is not a function(?:$|\. \()/, "not a function"],
  [/ is not defined$|^Can't find variable: /, "not defined"],
  [/ is not iterable/, "not iterable"],
  [/^Maximum call stack size exceeded/, "call stack exceeded"],
  [/^Invalid (?:array|string) length/, "invalid length"],
  [/ (?:in|is not valid) JSON/, "invalid JSON"],
  [/^Failed to fetch dynamically imported module/, "module could not be loaded"],
];

/** `name@address:row:column`: how Safari and Firefox write every line, without a message above. */
const namedFrame = /^(?:([^@]{0,200})@)?(\S+?):(\d+):(\d+)$/;
const isNamedStack = (stack: string) => {
  const lines = stack.split("\n").filter((line) => line.trim());
  return (
    lines.length > 0 &&
    lines.every((line) => namedFrame.test(line) || line.endsWith("[native code]")) &&
    lines.some((line) => line.includes("@"))
  );
};

/** Everything after the message, so that text inside a message cannot pass for a code location. */
function stackBelowMessage(error: Error): string {
  const stack = Predicate.isString(error.stack) ? error.stack : "";
  if (!error.message || isNamedStack(stack)) return stack;
  const message = stack.indexOf(error.message);
  return message < 0 ? "" : stack.slice(message + error.message.length);
}

/** Places in Cake's built or source files and its packages. Every other path is left out. */
export function codeLocations(stack: string): readonly string[] {
  const locations: string[] = [];
  for (const line of stack.split("\n")) {
    const frame =
      /^\s*at (?:async )?(?:(.{1,200}?) (?:\[as [^\]]*\] )?\()?([^()\s]+):(\d+):(\d+)\)?$/.exec(
        line,
      ) ?? namedFrame.exec(line);
    if (!frame) continue;
    const [, name, source = "", row, column] = frame;
    const path = source
      .split(/[?#]/)[0]!
      // Cake can itself be in a directory named `src`, whose other names are the user's.
      .replace(/^.*\/(?=out\/(?:main|preload|renderer|browser)\/)/, "");
    const file = /(?:^|\/)((?:out|node_modules|assets|src)\/.*)$|^(node:.*)$/.exec(path);
    if (!file) continue;
    const kept = (file[1] ?? file[2])!.replace(
      /^node_modules\/\.pnpm\/.*?\/node_modules\//,
      "node_modules/",
    );
    // How Effect runs an operation is in every stack and explains none.
    if (kept.startsWith("node_modules/effect/")) continue;
    const place = `${kept}:${row}:${column}`;
    const caller = name?.replace(/^new /, "");
    const location = caller && /^[\w$.<>#]{1,80}$/.test(caller) ? `${caller} ${place}` : place;
    if (codeLocation.test(location)) locations.push(location);
    if (locations.length === MAX_LOCATIONS) break;
  }
  return locations;
}

function describe(error: unknown) {
  if (!Predicate.isObject(error)) return { type: "NotAnError" };
  const tag = "_tag" in error ? error._tag : undefined;
  const name = "name" in error ? error.name : undefined;
  const reason = "reason" in error ? error.reason : undefined;
  const code =
    "code" in error && isIdentifier(error.code, 40)
      ? error.code
      : Predicate.isObject(reason) && "_tag" in reason && isIdentifier(reason._tag, 40)
        ? reason._tag
        : undefined;
  const operation =
    "operation" in error && isIdentifier(error.operation) ? error.operation : undefined;
  const message = error instanceof Error ? error.message : "";
  const hint = hints.find(([pattern]) => pattern.test(message))?.[1];
  const at = error instanceof Error ? codeLocations(stackBelowMessage(error)) : [];
  return {
    type: isIdentifier(tag) ? tag : isIdentifier(name) ? name : "UnnamedError",
    ...(code ? { code } : null),
    ...(operation ? { operation } : null),
    ...(hint ? { hint } : null),
    ...(at.length ? { at } : null),
  };
}

/** Never throws: an error object may have getters that do. */
export function safeError(error: unknown): SafeError {
  try {
    const cause = Predicate.isObject(error) && "cause" in error ? error.cause : undefined;
    return { ...describe(error), ...(cause ? { cause: describe(cause) } : null) };
  } catch {
    return { type: "UnreadableError" };
  }
}
