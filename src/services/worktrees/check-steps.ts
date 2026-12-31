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

/** The file in which a step tells its status and a link. Each step has one of its own. */
export const REPORT_VARIABLE = "CAKE_MERGE_CHECK_STATUS";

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
  /** The same, but each later command first adds its position and the second to `file`, and then
   * writes to its own one of `logs` and finds its own one of `reports` in the environment. */
  readonly marked: (
    file: string,
    logs: ReadonlyArray<string>,
    reports: ReadonlyArray<string>,
  ) => string;
}
export interface CheckSteps {
  readonly commands: ReadonlyArray<string>;
  /** From this step on, all of them can run at the same time, each in a shell of its own. */
  readonly together?: number;
  /** A script of these steps alone, in their order. Earlier steps that set up the shell run too. For
   * a single step they are a part of it. */
  readonly only: (parts: ReadonlyArray<CheckPart>) => CheckScript;
}

/** `2>&1` and `&>file` redirect. Any other single `&` runs in the background. */
const startsBackground = (script: string, index: number) =>
  script[index - 1] !== ">" && script[index - 1] !== "<" && script[index + 1] !== ">";
const unquoted = (value: string) => value.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "x").trim();
const shellQuote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

/**
 * The project's own word that the lines after this one do not depend on each other. To a shell it
 * is a comment, so the script means the same without Cake, one line after the other.
 */
const parallelLine = /^[ \t]*#[ \t]*parallel[ \t]*$/m;

interface Sequence {
  readonly steps: ReadonlyArray<string>;
  readonly separator: " &&" | "\n";
}

/** Whether a shell can run this line alone, and waits for all of it. */
function isWholeCommand(line: string) {
  if (compoundWords.has(line.split(/[\s(;]/, 1)[0] ?? "") && !/^\{\s.*[;\s]\}$/.test(line))
    return false;
  // The quotes of `$'…'` follow other rules.
  if (/^[\w-]+\s*\(\s*\)|\$'/.test(line)) return false;
  let depth = 0;
  let quote: string | undefined;
  let end = line.length;
  for (let index = 0; index < end; index += 1) {
    const character = line[index]!;
    if (quote) {
      if (character === "\\" && quote !== "'") index += 1;
      else if (character === quote) quote = undefined;
      else if (quote === '"' && (character === "`" || line.startsWith("$(", index))) return false;
      continue;
    }
    if (character === "\\") index += 1;
    else if (character === "'" || character === '"' || character === "`") quote = character;
    else if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
    else if (character === "#" && /\s/.test(line[index - 1] ?? " ")) end = index;
    else if (line.startsWith("<<", index)) return false;
    else if (line.startsWith("&&", index)) index += 1;
    else if (character === "&" && startsBackground(line, index)) return false;
    if (depth < 0) return false;
  }
  return !quote && depth === 0 && !/(?:&&|\|)$/.test(line.slice(0, end).trimEnd());
}

/** The lines after the mark. Undefined if one of them is not a command of its own. */
function linesOf(text: string) {
  const lines = text
    .replaceAll("\\\n", " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  return lines.length && lines.every(isWholeCommand) ? lines : undefined;
}

/**
 * The commands of a check script that runs them one after the other and ends at the first failure:
 * either all joined by `&&`, or on lines of their own, which `set -e` ends in the same way. After a
 * line `# parallel`, each line is a step that can run beside the others.
 *
 * Undefined for a single command and for everything else, because a guess could show a step as
 * passed that failed. Then the script runs as it is.
 */
export function checkStepsOf(script: string): CheckSteps | undefined {
  const [before = "", after, ...more] = script.split(parallelLine);
  if (more.length) return undefined;
  const lines = after === undefined ? [] : linesOf(after);
  const sequence: Sequence | undefined =
    after !== undefined && !before.trim() ? { steps: [], separator: "\n" } : sequenceOf(before);
  if (!lines || !sequence || sequence.steps.length + lines.length < 2) return undefined;
  const { separator } = sequence;
  const together = after === undefined ? undefined : sequence.steps.length;
  // As a group it stays one command after `&&`, and fails like the line would alone.
  const texts = [...sequence.steps, ...lines.map((line) => ` {\n${line}\n}`)];
  const commands = [...sequence.steps, ...lines].map((text) =>
    text.replaceAll("\\\n", " ").replace(/\s+/g, " ").trim(),
  );
  return {
    commands,
    ...(together === undefined ? null : { together }),
    only: (parts) => {
      const last = Math.max(...parts.map(({ step }) => step));
      const chosen = texts.flatMap((text, step) => {
        const part = parts.find((item) => item.step === step);
        const setsUp = step < Math.min(last, together ?? last) && changesShell.test(unquoted(text));
        if (!part && !setsUp) return [];
        const command = part?.command;
        return [
          {
            step,
            command: command ?? commands[step]!,
            // A shell of its own, so that it can hold anything and fails as a whole.
            text: command === undefined ? text : ` /bin/sh -ec ${shellQuote(command)}`,
          },
        ];
      });
      const join = (mark: (position: number) => string) =>
        chosen
          .map(({ text }, position) =>
            position === 0 ? text : `${separator}${mark(position)}${text}`,
          )
          .join("");
      const whole = chosen.length === texts.length && !parts.some(({ command }) => command);
      const selected = whole ? script : join(() => "");
      const told = parts.length === 1 ? chosen.slice(-1) : chosen;
      return {
        commands: told.map(({ command }) => command),
        steps: told.map(({ step }) => step),
        script: selected,
        marked: (file, logs, reports) =>
          told.length === 1
            ? selected
            : // Always succeeds, so it neither ends the script nor lets a failed step pass.
              join((position) => {
                const log = shellQuote(logs[position] ?? "");
                return ` { echo ${position} $(date +%s) >>${shellQuote(file)} || :; } 2>/dev/null${separator} { [ ! -w ${log} ] || exec >>${log} 2>&1; }${separator} export ${REPORT_VARIABLE}=${shellQuote(reports[position] ?? "")}${separator}`;
              }),
      };
    },
  };
}

function sequenceOf(script: string): Sequence | undefined {
  if (readsPreviousStatus.test(script)) return undefined;
  const steps: string[] = [];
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
    steps.push(script.slice(start, end));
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
  if (!close(script.length) || open || !steps.length) return undefined;
  for (const step of steps) {
    const command = step.trim();
    const word = command.split(/[\s(;]/, 1)[0] ?? "";
    const isGroup = /^\{\s/.test(command);
    if ((!isGroup && compoundWords.has(word)) || /^[\w-]+\s*\(\s*\)/.test(command))
      return undefined;
  }
  return { steps, separator: kind === "and" ? " &&" : "\n" };
}
