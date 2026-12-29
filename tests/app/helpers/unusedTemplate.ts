/** For a test whose agent creates no widget from a skill's template. */
export const unusedTemplate = (): never => {
  throw new Error("Unexpected skill widget template");
};
