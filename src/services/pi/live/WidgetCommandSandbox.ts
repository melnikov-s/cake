import { schemaToType } from "@earendil-works/pi-codemode/declarations";
import { Effect, Option, Schema } from "effect";
import { ArtifactStateEdit } from "../../../contracts/artifacts/artifact-state";
import { maximumAgentResultCharacters } from "../../../contracts/artifacts/artifact-state-parts";
import {
  type WidgetCommand,
  WidgetCommandError,
  WidgetCommands,
  WidgetCommandsSource,
} from "../../../contracts/widgets/widget-commands";
import { withoutGuideTags } from "../../../contracts/widgets/widget-guide";
import { compileArtifactTools } from "../../artifact-runtime/artifact-tool-schemas";

export const widgetCommandLimits = {
  timeoutMs: 5_000,
  /** A state can have 16 MiB, which needs several times as much once it is parsed. */
  memoryBytes: 256 * 1024 * 1024,
  /** Leaves room for the frame around it in what an agent can read of one call. */
  resultCharacters: maximumAgentResultCharacters - 1_000,
  /** All commands together, as an agent reads them. */
  listCharacters: 8_000,
} as const;
const messageCharacters = 2_000;

/** What one run may give back. Anything else means a mistake in the command. */
const WidgetCommandOutcome = Schema.Struct({
  edits: Schema.optionalKey(Schema.Array(ArtifactStateEdit).check(Schema.isMaxLength(20_000))),
  result: Schema.optionalKey(Schema.Json),
});

const failure = (message: string) => new WidgetCommandError({ message });
/** What a command says about its failure is data that can quote the widget's state. */
const quoted = (message: string) => withoutGuideTags(message.slice(0, messageCharacters));

const program = (source: string, use: string) => `
const __given = await __widgetData();
const __commands = await (async () => {\n${source}\n})();
if (!__commands || typeof __commands !== "object") throw new Error("Commands must return an object of commands by name");
${use}
`;
const declare = `return Object.entries(__commands).map(([name, command]) => {
  if (typeof command?.run !== "function") throw new Error("Command " + name + " has no function run");
  return { name, description: command.description, inputSchema: command.inputSchema };
});`;
const run = `return (await __commands[__given.name].run(__given.state, __given.input)) ?? {};`;

/**
 * Runs in a QuickJS worker of its own, which ends with the call. The only function that Cake adds
 * returns the data for this run, so there are no files, no network and no Cake commands to call.
 */
const execute = Effect.fn("WidgetCommands.execute")(function* (code: string, data: Schema.Json) {
  const result = yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      try: async () => {
        const { CodemodeSandbox } = await import("@earendil-works/pi-codemode");
        let given: Schema.Json | undefined = data;
        return new CodemodeSandbox({
          timeoutMs: widgetCommandLimits.timeoutMs,
          memoryLimitBytes: widgetCommandLimits.memoryBytes,
          globals: [
            {
              name: "__widgetData",
              // Once: a loop could otherwise make Cake hold many copies of a large state.
              execute: () => {
                const once = given;
                given = undefined;
                return once ?? null;
              },
            },
          ],
        });
      },
      catch: (cause) => failure(`Cake's sandbox did not start: ${String(cause)}`),
    }),
    (sandbox) =>
      Effect.tryPromise({
        try: (signal) => sandbox.execute(code, { signal }),
        catch: (cause) => failure(`Cake's sandbox failed: ${String(cause)}`),
      }),
    (sandbox) => Effect.promise(() => sandbox.close()),
  );
  if (result.ok) return result.value;
  const { kind, message } = result.error;
  return yield* failure(
    kind === "timeout"
      ? `It took longer than ${widgetCommandLimits.timeoutMs / 1_000} seconds and was stopped.`
      : quoted(message),
  );
});

/** Each command with its input as a TypeScript type, which is much shorter than the JSON schema. */
export const describeWidgetCommands = ({ list }: Pick<WidgetCommands, "list">) =>
  list
    .map(
      ({ name, description, inputSchema }) =>
        `${name}: ${description.trim()}\ninput: ${schemaToType(inputSchema === true || inputSchema === false ? inputSchema : { ...inputSchema })}`,
    )
    .join("\n\n");

/** Reads what the source declares. Fails if an agent could not use it. */
export const prepareWidgetCommands = Effect.fn("WidgetCommands.prepare")(function* (
  source: string,
) {
  const code = yield* Schema.decodeUnknownEffect(WidgetCommandsSource)(source).pipe(
    Effect.mapError((cause) => failure(`Commands can't be used: ${cause.message}`)),
  );
  const declared = yield* execute(program(code, declare), null).pipe(
    Effect.mapError(({ message }) => failure(`Commands can't be used: ${message}`)),
  );
  const list = yield* Schema.decodeUnknownEffect(WidgetCommands.fields.list)(declared).pipe(
    Effect.mapError((cause) =>
      failure(
        `Commands can't be used: each needs a name, a description and an inputSchema. ${quoted(cause.message)}`,
      ),
    ),
  );
  yield* compileArtifactTools(list.map((command) => ({ ...command, outputSchema: true }))).pipe(
    Effect.mapError(({ message }) => failure(`Commands can't be used: ${quoted(message)}`)),
  );
  const { length } = describeWidgetCommands({ list });
  if (length > widgetCommandLimits.listCharacters)
    return yield* failure(
      `Commands can't be used: their descriptions and inputs take ${length} characters to read, more than ${widgetCommandLimits.listCharacters}.`,
    );
  return { source: code, list } satisfies WidgetCommands;
});

const strict = { onExcessProperty: "error" } as const;

/** One run on a copy of the state. It saves nothing. */
export const runWidgetCommand = Effect.fn("WidgetCommands.run")(function* (
  commands: WidgetCommands,
  name: WidgetCommand["name"],
  state: Schema.Json,
  input: Schema.Json,
) {
  const said = (message: string) => failure(`${name}: ${message} Nothing was saved.`);
  const returned = yield* execute(program(commands.source, run), { name, state, input }).pipe(
    Effect.mapError(({ message }) => said(message)),
  );
  const outcome = Schema.decodeUnknownOption(WidgetCommandOutcome, strict)(returned);
  if (Option.isNone(outcome))
    return yield* said(
      "It returned something other than {edits, result}, with up to 20,000 edits.",
    );
  const { edits = [], result = null } = outcome.value;
  const { length } = JSON.stringify(result);
  if (length > widgetCommandLimits.resultCharacters)
    return yield* said(
      `Its result has ${length} characters, more than ${widgetCommandLimits.resultCharacters}. Ask for less at once.`,
    );
  return { edits, result };
});
