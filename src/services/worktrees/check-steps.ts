/** Words that start or belong to a compound command. What runs inside one cannot be told apart. */
const compoundWords = new Set(
  "! { } [[ if then else elif fi for while until do done case esac select function".split(" "),
);
/** The mark between two steps, or going on after a failure, would change what these mean. The
 * quotes of `$'…'` follow other rules. */
const readsPreviousStatus = /\$\{?\?|PIPESTATUS|\bset\s+\+|\btrap\b|\$'/;

export interface CheckSteps {
  readonly commands: ReadonlyArray<string>;
  /** The same script, which also adds the index of each later step to a file when it starts. */
  readonly marked: (file: string) => string;
}

const shellQuote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

/**
 * The commands of a check script that runs them one after the other and ends at the first failure:
 * either all joined by `&&`, or on lines of their own, which `set -e` ends in the same way.
 * Undefined for a single command and for everything else, because a guess could show a step as
 * passed that failed.
 */
export function checkStepsOf(script: string): CheckSteps | undefined {
  if (readsPreviousStatus.test(script)) return undefined;
  const steps: Array<{ readonly start: number; readonly end: number }> = [];
  let kind: "and" | "sequence" | undefined;
  let start = 0;
  let depth = 0;
  let quote: string | undefined;
  /** After `&&` a line break continues the chain. */
  let open = false;
  const close = (end: number, separator?: "and" | "sequence") => {
    const empty = script.slice(start, end).trim() === "";
    if (empty) return separator !== "and" && !(open && separator === undefined);
    steps.push({ start, end });
    open = separator === "and";
    if (separator === undefined) return true;
    // A trailing line break or semicolon separates nothing.
    if (separator === "sequence" && script.slice(end).replace(/[\s;]+/g, "") === "") return true;
    if (kind !== undefined && kind !== separator) return false;
    kind = separator;
    return true;
  };
  for (let index = 0; index < script.length; index += 1) {
    const character = script[index]!;
    if (quote) {
      if (character === "\\" && quote !== "'") index += 1;
      else if (character === quote) quote = undefined;
      // Command substitution in quotes can hold quotes of its own.
      else if (quote === '"' && (character === "`" || script.startsWith("$(", index)))
        return undefined;
      continue;
    }
    if (character === "\\") index += 1;
    else if (character === "'" || character === '"' || character === "`") quote = character;
    else if (character === "(") depth += 1;
    else if (character === ")") {
      depth -= 1;
      if (depth < 0) return undefined;
    } else if (character === "#" && (index === 0 || /\s/.test(script[index - 1]!)))
      return undefined;
    else if (script.startsWith("<<", index)) return undefined;
    else if (depth > 0) continue;
    else if (script.startsWith("&&", index)) {
      if (!close(index, "and")) return undefined;
      index += 1;
      start = index + 1;
    } else if (script.startsWith("||", index)) return undefined;
    else if (character === "&") {
      // `2>&1` and `&>file` redirect. Anything else runs in the background.
      if (script[index - 1] !== ">" && script[index - 1] !== "<" && script[index + 1] !== ">")
        return undefined;
    } else if (character === ";" || character === "\n") {
      if (script[index + 1] === ";") return undefined;
      if (character === ";" && script.slice(start, index).trim() === "") return undefined;
      if (open && character === "\n" && script.slice(start, index).trim() === "") continue;
      if (!close(index, "sequence")) return undefined;
      start = index + 1;
    }
  }
  if (quote || depth > 0 || !close(script.length) || open || steps.length < 2) return undefined;
  const commands = steps.map(({ start, end }) =>
    script.slice(start, end).replaceAll("\\\n", " ").replace(/\s+/g, " ").trim(),
  );
  for (const command of commands) {
    const word = command.split(/[\s(;]/, 1)[0] ?? "";
    if (compoundWords.has(word) || /^[\w-]+\s*\(\s*\)/.test(command)) return undefined;
  }
  return {
    commands,
    marked: (file) =>
      steps
        .map(({ start, end }, index) => {
          const command = script.slice(start, end);
          if (index === 0) return script.slice(0, end);
          const between = script.slice(steps[index - 1]!.end, start);
          // Always succeeds, so it neither ends the script nor lets a failed step pass.
          const mark = `{ echo ${index} >>${shellQuote(file)} || :; } 2>/dev/null`;
          return `${between} ${mark}${kind === "and" ? " &&" : "\n"} ${command}`;
        })
        .join("") + script.slice(steps.at(-1)!.end),
  };
}
