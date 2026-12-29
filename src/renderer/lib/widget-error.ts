/** The error a widget described in a message, for Cake's log, which keeps only its type and hint. */
export function widgetError(description: string): Error {
  const [title = "", ...stack] = description.split("\n");
  const match = /^(?:Uncaught )?([A-Z]\w{0,60}(?:Error|Exception)): ?(.*)$/.exec(title);
  const error = new Error(match?.[2] ?? "");
  error.name = match?.[1] ?? "WidgetError";
  error.stack = stack.join("\n");
  return error;
}
