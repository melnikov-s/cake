import { expect, it } from "vitest";
import { deviceName } from "../../../../src/domain/remote-access/deviceName";

const webKit = "AppleWebKit/605.1.15 (KHTML, like Gecko)";
const iPhone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)";
const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const chromium = "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0";

it.each([
  [`${iPhone} ${webKit} Version/18.5 Mobile/15E148 Safari/604.1`, "Safari on iPhone"],
  [`${iPhone} ${webKit} CriOS/140.0.0.0 Mobile/15E148 Safari/604.1`, "Chrome on iPhone"],
  // Opened from the Home Screen, Safari leaves its name out.
  [`${iPhone} ${webKit} Mobile/15E148`, "iPhone"],
  [`${mac} ${webKit} Version/18.5 Safari/605.1.15`, "Safari on Mac"],
  [`${mac} ${chromium} Safari/537.36`, "Chrome on Mac"],
  [
    `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chromium} Safari/537.36 Edg/140.0`,
    "Edge on Windows",
  ],
  [
    `Mozilla/5.0 (Linux; Android 15; SM-S921B) ${chromium.replace("Chrome", "SamsungBrowser/28.0 Chrome")} Mobile Safari/537.36`,
    "Samsung Internet on Android",
  ],
  ["Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", "Firefox on Linux"],
])("names %s", (userAgent, name) => expect(deviceName(userAgent)).toBe(name));

it("keeps nothing of a header that it doesn't recognize", () => {
  for (const claimed of [undefined, "", "<b>Your bank</b>", `${"x".repeat(600)} iPhone`])
    expect(deviceName(claimed)).toBe("Unknown browser");
});
