import type { TutorCheckpointTarget } from "../../contracts/tutor/tutor-checkpoint";

export interface CheckpointSource {
  readonly label: string;
  readonly skills: readonly { readonly id: string; readonly title: string }[];
  readonly chapter?: {
    readonly passages: readonly {
      readonly sectionTitle: string;
      readonly physicalPage: number;
      readonly printedPage: number | null;
      readonly text: string;
    }[];
  };
}

export type ResolveCheckpointSource = (target: TutorCheckpointTarget) => CheckpointSource;

interface CheckpointSection {
  readonly title: string;
  readonly startPage: number;
  readonly endPage: number;
  readonly text: string;
}

const MAX_PASSAGES = 5;
const PASSAGE_CHARS = 1_600;

/** Include both ends when sampling a range, and its center when taking just one. */
function sample<T>(entries: readonly T[], limit: number) {
  if (entries.length <= limit) return entries;
  const indices = Array.from({ length: limit }, (_, index) =>
    limit === 1
      ? Math.floor(entries.length / 2)
      : Math.round((index * (entries.length - 1)) / (limit - 1)),
  );
  return indices.flatMap((index) => entries.slice(index, index + 1));
}

/** Sample ordered, readable sections first; read at most five actual section chunks. */
export function checkpointChapterSource<T>(input: {
  readonly chapterTitle: string;
  readonly pageOneOffset: number;
  readonly sections: readonly T[];
  readonly readSection: (section: T) => CheckpointSection;
}) {
  const sections = sample(input.sections, MAX_PASSAGES);
  const passages = sections.flatMap((entry, index) => {
    const section = input.readSection(entry);
    const markers = [...section.text.matchAll(/^\[PDF page (\d+)\]\n/gm)].filter(
      (marker) => Number(marker[1]) >= section.startPage && Number(marker[1]) <= section.endPage,
    );
    const pages = markers.flatMap((marker, index) => {
      const physicalPage = Number(marker[1]);
      const text = section.text
        .slice(marker.index + marker[0].length, markers[index + 1]?.index)
        .trim();
      return text ? [{ physicalPage, text }] : [];
    });
    const limit =
      Math.floor(MAX_PASSAGES / sections.length) + Number(index < MAX_PASSAGES % sections.length);
    return sample(pages, limit).map(({ physicalPage, text }) => ({
      sectionTitle: section.title,
      physicalPage,
      printedPage:
        physicalPage < input.pageOneOffset ? null : physicalPage - input.pageOneOffset + 1,
      text: text.slice(0, PASSAGE_CHARS).replace(/[\uD800-\uDBFF]$/, ""),
    }));
  });
  if (!passages.length) throw new Error("No extracted text is available for this chapter");
  return { label: input.chapterTitle, chapter: { passages } };
}
