import type { TaskInputReference } from "../../contracts/conversations/task-input";
import { MAX_USER_IMAGES } from "../../contracts/widgets/widget-message";
import {
  MAX_CHAT_IMAGES,
  widgetPictureName,
  type WidgetChatMessage,
} from "../../contracts/widgets/widget-view";

/** The message that a widget wrote for one turn. */
export interface WrittenTurn {
  readonly message: WidgetChatMessage;
  /** What `message.repeatImages` names. */
  readonly repeated: readonly TaskInputReference[];
}
export interface JoinedTurns extends WrittenTurn {
  /** The pictures that still have the names of the last turn. Undefined means all of them. */
  readonly known?: ReadonlySet<string>;
}

const pictureNames = /(?<![\w./-])[\w-][\w.-]*\.(?:png|jpe?g|gif|webp)(?![\w-]|\.\w)/gi;
const footnoteNames = /\[\^([\w.-]+)\]/g;
const footnoteDefinitions = /^ {0,3}\[\^([\w.-]+)\]:/gm;

/** Gives a name that is taken the first free number, and takes it. */
function freeName(name: string, taken: Set<string>) {
  const [, stem, ending] = /^(.*?)(\.[^.]*)?$/s.exec(name)!;
  let free = name;
  for (let number = 1; taken.has(free); number++) free = `${stem}-${number}${ending ?? ""}`;
  taken.add(free);
  return free;
}
const latest = <T>(items: readonly T[], count: number) =>
  items.slice(Math.max(0, items.length - count));

/**
 * One message of several turns in a row. Each was written on its own, so two of them can use the same
 * name for different pictures or footnotes. The later one keeps it, and the other one gets a new name,
 * which a comment tells the agent. A repeated picture is stored under its name and always keeps it.
 */
export function joinTurns(turns: readonly WrittenTurn[]): JoinedTurns {
  const last = turns.at(-1)!;
  if (turns.length === 1) return last;
  const { id } = last.message;
  if (!turns.some(({ message }) => message.format))
    return {
      message: {
        id,
        text: turns.map(({ message }) => message.text).join("\n\n"),
        images: latest(
          turns.flatMap(({ message }) => message.images),
          MAX_CHAT_IMAGES,
        ),
      },
      repeated: [],
      known: new Set(),
    };

  const repeated = latest(
    [
      ...new Map(
        turns.flatMap((turn) => turn.repeated.map((reference) => [reference.id, reference])),
      ).values(),
    ],
    MAX_CHAT_IMAGES,
  );
  const takenPictures = new Set(repeated.map(({ name }) => name));
  const takenFootnotes = new Set<string>();
  const parts = turns
    .toReversed()
    .map(({ message: { text, images, userImages = [] } }) => {
      const names = new Map<string, string>();
      const files = [...images, ...userImages].map((image, index) => {
        const name = widgetPictureName(image, index);
        names.set(name, freeName(name, takenPictures));
        return new File([image], names.get(name)!, { type: image.type });
      });
      const footnotes = new Map(
        [...new Set([...text.matchAll(footnoteDefinitions)].map(([, name]) => name!))].map(
          (name) => [name, freeName(name, takenFootnotes)],
        ),
      );
      const renamed = [
        ...names,
        ...[...footnotes].map(([name, now]) => [`[^${name}]`, `[^${now}]`] as const),
      ].filter(([name, now]) => name !== now);
      const note = `<!-- Cake joined parts that the widget wrote one after another. Renamed in the part above: ${renamed
        .map(([name, now]) => `${name} is now ${now}`)
        .join(", ")}. -->`;
      return {
        names,
        text: [
          text
            .replace(pictureNames, (name) => names.get(name) ?? name)
            .replace(footnoteNames, (all, name) =>
              footnotes.has(name) ? `[^${footnotes.get(name)}]` : all,
            ),
          ...(renamed.length ? [note] : []),
        ].join("\n\n"),
        images: files.slice(0, images.length),
        userImages: files.slice(images.length),
      };
    })
    .toReversed();
  return {
    message: {
      id,
      format: "markdown",
      text: parts.map(({ text }) => text).join("\n\n"),
      images: latest(
        parts.flatMap(({ images }) => images),
        MAX_CHAT_IMAGES - repeated.length,
      ),
      userImages: latest(
        parts.flatMap(({ userImages }) => userImages),
        MAX_USER_IMAGES,
      ),
    },
    repeated,
    known: new Set([
      ...[...parts.at(-1)!.names].flatMap(([name, now]) => (name === now ? [name] : [])),
      ...last.repeated.map(({ name }) => name),
    ]),
  };
}
