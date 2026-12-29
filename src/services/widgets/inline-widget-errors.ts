/** Safari keeps the message out of an error's stack, so a stack alone does not say what failed. */
function reportErrors(token: string) {
  const describe = (error: unknown, fallback: string) => {
    if (!(error instanceof Error)) return error ? String(error) : fallback;
    const title = `${error.name}: ${error.message}`;
    const stack = error.stack ?? "";
    return stack.includes(error.message) && stack.includes(error.name)
      ? stack
      : `${title}\n${stack}`;
  };
  const send = (value: string) =>
    parent.postMessage({ source: "cake-inline-widget", token, type: "error", value }, "*");
  addEventListener("error", (event) =>
    send(describe(event.error, event.message || "Widget runtime error")),
  );
  addEventListener("unhandledrejection", (event) =>
    send(describe(event.reason, "Unhandled widget rejection")),
  );
}

/** First in the document, so that this report comes before the one of an older saved document. */
export const inlineWidgetErrorScript = (token: string) =>
  `<script>(${reportErrors.toString()})(${JSON.stringify(token)});</script>`;
