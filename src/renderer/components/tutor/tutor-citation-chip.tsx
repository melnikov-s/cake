import { observer, useStore } from "r-state-tree/react";
import { tutorPageLabel } from "../../../contracts/tutor/tutor-page-display";
import type { TutorCitation } from "../../../contracts/tutor/tutor-state";
import { RootStore } from "../../stores/RootStore";
import { Chip } from "../ui/chip";
import { FileIcon } from "../ui/icons";

export const TutorCitationChip = observer(function TutorCitationChip({
  citation,
}: {
  citation: TutorCitation;
}) {
  const tutor = useStore(RootStore).tutorStore;
  const book = tutor.props.learning.state?.items.find((item) => item.id === citation.bookId);
  const page =
    book?.kind === "book"
      ? tutorPageLabel(citation.physicalPage, book.pageOneOffset)
      : citation.printedPage;
  return (
    <Chip
      icon={<FileIcon />}
      disabled={!book}
      onClick={() => tutor.viewCitation(citation)}
      aria-label={`Open PDF citation p. ${page}`}
      title={citation.quote ?? `PDF page ${citation.physicalPage}`}
    >
      p. {page}
    </Chip>
  );
});
