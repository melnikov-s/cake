/** Recognize old stored selections without registering or offering the provider. */
export const isRetiredModel = (selection?: { readonly provider: string }) =>
  selection?.provider === "antigravity";

export const retiredModelName = "Antigravity (removed)";
export const retiredModelMessage =
  "Antigravity was removed from Cake. Choose another model and send again.";
