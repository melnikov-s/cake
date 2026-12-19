/** Recognize old stored selections without registering or offering the provider. */
export const isRetiredModel = (selection?: {
  readonly provider: string;
  readonly integration?: string;
}) => selection?.provider === "antigravity" && (selection.integration ?? "pi") === "pi";

export const retiredModelName = "Antigravity (removed)";
export const retiredModelMessage =
  "Antigravity was removed from Cake. Choose another model and send again.";
