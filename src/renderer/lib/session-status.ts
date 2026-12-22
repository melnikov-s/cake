const separator = /^[.:/_\-\s]+/;

/**
 * A status key's readable part. Integrations namespace their keys ("acme.env"), which only
 * repeats the name already shown for the session. Undefined when the key is nothing else.
 */
export function sessionStatusLabel(key: string, integrationNames: readonly string[]) {
  const lowerKey = key.toLowerCase();
  for (const name of integrationNames) {
    if (!name || !lowerKey.startsWith(name.toLowerCase())) continue;
    const rest = key.slice(name.length);
    if (!rest) return undefined;
    // "acmeology" is a different word, not a namespaced key.
    if (separator.test(rest)) return rest.replace(separator, "") || undefined;
  }
  return key;
}

/** Less room than this shows too little of a status to be worth truncating it. */
const MINIMUM_TRUNCATED_WIDTH = 120;

/**
 * How many leading statuses to show on one line, keeping room for the hidden-count badge.
 * The last one shown may be truncated, when a readable part of it still fits.
 */
export function fittingStatusCount(
  available: number,
  widths: readonly number[],
  overflowWidth: number,
) {
  const total = widths.reduce((sum, width) => sum + width, 0);
  // Not laid out (hidden pane): nothing to fit until there is a width.
  if (available <= 0 || total <= available) return widths.length;
  let used = 0;
  let count = 0;
  for (const width of widths) {
    if (used + width + overflowWidth > available) break;
    used += width;
    count += 1;
  }
  const hiddenAfterNext = widths.length - count - 1;
  const room = available - used - (hiddenAfterNext > 0 ? overflowWidth : 0);
  return room >= MINIMUM_TRUNCATED_WIDTH ? count + 1 : count;
}
