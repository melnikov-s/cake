import { createContext } from "r-state-tree";
import type { TutorPdfView } from "../../../contracts/tutor/tutor-pdf-view";

export const TutorPdfViewContext = createContext<() => TutorPdfView>();
