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
  const send = (type: string, value: string | { kind: string; text: string }) =>
    parent.postMessage({ source: "cake-inline-widget", token, type, value }, "*");
  addEventListener("error", (event) =>
    send("error", describe(event.error, event.message || "Widget runtime error")),
  );
  addEventListener("unhandledrejection", (event) =>
    send("error", describe(event.reason, "Unhandled widget rejection")),
  );
  // The rest does not stop the widget. It is only for the agent that is asked to fix it.
  const problem = (kind: string, text: string) => send("problem", { kind, text });
  const log = console.error;
  console.error = (...values: unknown[]) => {
    log.apply(console, values);
    // A plain message is often only a warning. A logged error is one that the widget caught.
    const error = values.find((value) => value instanceof Error);
    if (error) problem("logged", describe(error, ""));
  };
  addEventListener("securitypolicyviolation", ({ blockedURI, effectiveDirective }) =>
    // What follows the path can hold keys of the user.
    problem("blocked", `${effectiveDirective} does not allow ${blockedURI.split(/[?#]/, 1)[0]}`),
  );
}

/** First in the document, so that this report comes before the one of an older saved document. */
export const inlineWidgetErrorScript = (token: string) =>
  `<script>(${reportErrors.toString()})(${JSON.stringify(token)});</script>`;
