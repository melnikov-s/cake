/** Ephemeral display metadata, not a second draft. Applies only to this exact field value. */
export interface ProvisionalTextSpan {
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

/** Keep the surrounding draft and its join whitespace intact. */
export function replaceProvisionalText(span: ProvisionalTextSpan, text: string): string {
  const original = span.value.slice(span.start, span.end);
  const speech = text.trim()
    ? (original.match(/^\s*/)?.[0] ?? "") + text.trim() + (original.match(/\s*$/)?.[0] ?? "")
    : "";
  return span.value.slice(0, span.start) + speech + span.value.slice(span.end);
}
