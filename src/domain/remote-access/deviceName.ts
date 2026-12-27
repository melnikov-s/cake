const browsers = [
  [/\bEdg(?:e|A|iOS)?\//, "Edge"],
  [/\b(?:OPR|OPiOS|OPT)\//, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\b(?:Firefox|FxiOS)\//, "Firefox"],
  [/\b(?:Chrome|CriOS)\//, "Chrome"],
  [/\bVersion\/[\d.]+ .*\bSafari\//, "Safari"],
] as const;
const devices = [
  [/\biPhone\b/, "iPhone"],
  [/\biPad\b/, "iPad"],
  [/\bAndroid\b/, "Android"],
  [/\bMacintosh\b/, "Mac"],
  [/\bWindows\b/, "Windows"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bLinux\b/, "Linux"],
] as const;

/** A readable name for what a client says it is. The header is untrusted, so only these fixed
 * words are ever kept, never its text. */
export function deviceName(userAgent: string | undefined) {
  const claimed = (userAgent ?? "").slice(0, 512);
  const named = (names: ReadonlyArray<readonly [RegExp, string]>) =>
    names.find(([pattern]) => pattern.test(claimed))?.[1];
  const browser = named(browsers);
  const device = named(devices);
  if (browser && device) return `${browser} on ${device}`;
  return browser ?? device ?? "Unknown browser";
}
