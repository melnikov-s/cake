/** Words that start or belong to a compound command. What runs inside one cannot be told apart. A
 * whole `{ …; }` group is one step. */
const compoundWords = new Set(
  "! { } [[ if then else elif fi for while until do done case esac select function".split(" "),
);
/** The mark between two steps, or going on after a failure, would change what these mean. The
 * quotes of `$'…'` follow other rules. */
const readsPreviousStatus = /\$\{?\?|PIPESTATUS|\bset\s+\+|\btrap\b|\$'/;

/** Commands that change the shell for the steps after them, so those cannot run without them. */
const changesShell =
  /(?:^|[\s;&|{])(?:(?:cd|export|set|unset|source|\.|umask|ulimit|alias|eval|pushd|popd)\s|\w+=[^\s;&|]*\s*(?:$|[;&|}]))/;

/** A step to run, by its position. With `command`, that runs in its place. */
export interface CheckPart {
  readonly step: number;
  readonly command?: string | undefined;
}
interface CheckScript {
  /** What runs, in order, and which step of the whole check each command is. */
  readonly commands: ReadonlyArray<string>;
  readonly steps: ReadonlyArray<number>;
  readonly script: string;
  /** The same, which also adds the position of each later command, and the second, to a file when
   * it starts. */
  readonly marked: (file: string) => string;
}
export interface CheckSteps {
  readonly commands: ReadonlyArray<string>;
  /** A script of these steps alone, in their order. Earlier steps that set up the shell run too. */
  readonly only: (parts: ReadonlyArray<CheckPart>) => CheckScript;
}

/** `2>&1` and `&>file` redirect. Any other single `&` runs in the background. */
const startsBackground = (script: string, index: number) =>
  script[index - 1] !== ">" && script[index - 1] !== "<" && script[index + 1] !== ">";
const unquoted = (value: string) => value.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "x").trim();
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
  /** Inside `{ …; }`. */
  let group = false;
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
    else if (group) {
      const before = script.slice(start, index);
      const after = script[index + 1] ?? "\n";
      if (character === "}" && /[;\n]\s*$/.test(before) && /[\s;&|<>]/.test(after)) group = false;
      else if (character === "{" && /\s$/.test(before) && /\s/.test(after)) return undefined;
      else if (script.startsWith("&&", index)) index += 1;
      else if (character === "&" && startsBackground(script, index)) return undefined;
    } else if (
      character === "{" &&
      script.slice(start, index).trim() === "" &&
      /\s/.test(script[index + 1] ?? "")
    )
      group = true;
    else if (script.startsWith("&&", index)) {
      if (!close(index, "and")) return undefined;
      index += 1;
      start = index + 1;
    } else if (script.startsWith("||", index)) return undefined;
    else if (character === "&") {
      if (startsBackground(script, index)) return undefined;
    } else if (character === ";" || character === "\n") {
      if (script[index + 1] === ";") return undefined;
      if (character === ";" && script.slice(start, index).trim() === "") return undefined;
      if (open && character === "\n" && script.slice(start, index).trim() === "") continue;
      if (!close(index, "sequence")) return undefined;
      start = index + 1;
    }
  }
  if (quote || depth > 0 || group) return undefined;
  if (!close(script.length) || open || steps.length < 2) return undefined;
  const commands = steps.map(({ start, end }) =>
    script.slice(start, end).replaceAll("\\\n", " ").replace(/\s+/g, " ").trim(),
  );
  for (const command of commands) {
    const word = command.split(/[\s(;]/, 1)[0] ?? "";
    const isGroup = command.startsWith("{ ");
    if ((!isGroup && compoundWords.has(word)) || /^[\w-]+\s*\(\s*\)/.test(command))
      return undefined;
  }
  const separator = kind === "and" ? " &&" : "\n";
  return {
    commands,
    only: (parts) => {
      const last = Math.max(...parts.map(({ step }) => step));
      const chosen = steps.flatMap(({ start, end }, step) => {
        const part = parts.find((item) => item.step === step);
        const setsUp = step < last && changesShell.test(unquoted(script.slice(start, end)));
        if (!part && !setsUp) return [];
        const command = part?.command;
        return [
          {
            step,
            command: command ?? commands[step]!,
            // A shell of its own, so that it can hold anything and fails as a whole.
            text:
              command === undefined
                ? script.slice(start, end)
                : ` /bin/sh -ec ${shellQuote(command)}`,
          },
        ];
      });
      const join = (mark: (position: number) => string) =>
        chosen
          .map(({ text }, position) =>
            position === 0 ? text : `${separator}${mark(position)}${text}`,
          )
          .join("");
      const whole = chosen.length === steps.length && !parts.some(({ command }) => command);
      return {
        commands: chosen.map(({ command }) => command),
        steps: chosen.map(({ step }) => step),
        script: whole ? script : join(() => ""),
        marked: (file) =>
          // Always succeeds, so it neither ends the script nor lets a failed step pass.
          join(
            (position) =>
              ` { echo ${position} $(date +%s) >>${shellQuote(file)} || :; } 2>/dev/null${separator}`,
          ),
      };
    },
  };
}
