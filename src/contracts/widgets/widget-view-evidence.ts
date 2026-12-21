export const INITIAL_WIDGET_PREVIEW_LABEL = "Initial state—not current interactive view";

/** A screenshot for the authoring agent to check. The widget is not published yet. */
export const WIDGET_REVIEW_STATUS = "review-required";

export function retainedWidgetPreviewEvidence(exactRef: string) {
  return {
    provenance: "retained-initial-state" as const,
    label: INITIAL_WIDGET_PREVIEW_LABEL,
    exactRef,
    interactiveState: "unavailable: retained preview does not track interactive selections",
  };
}
