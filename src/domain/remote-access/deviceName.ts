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

/** The header is untrusted, so only these fixed words are ever kept, never its text. */
const named = (
  userAgent: string | undefined,
  names: ReadonlyArray<readonly [RegExp, string]>,
): string | undefined => {
  const claimed = (userAgent ?? "").slice(0, 512);
  return names.find(([pattern]) => pattern.test(claimed))?.[1];
};

/** Names a new passkey, such as "iPhone". It works in every browser of the device. */
export const passkeyName = (userAgent: string | undefined) => named(userAgent, devices) ?? "Device";

/** A readable name for what a client says it is, such as "Safari on iPhone". */
export function deviceName(userAgent: string | undefined) {
  const browser = named(userAgent, browsers);
  const device = named(userAgent, devices);
  if (browser && device) return `${browser} on ${device}`;
  return browser ?? device ?? "Unknown browser";
}
