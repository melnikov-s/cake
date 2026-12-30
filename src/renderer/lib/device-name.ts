import { isMacPlatform } from "./platform";

/** The browser's device in Settings. */
export function browserDeviceName({
  userAgent,
  maxTouchPoints,
}: Pick<Navigator, "userAgent" | "maxTouchPoints">) {
  if (/iPhone|iPod/.test(userAgent)) return "This iPhone";
  // An iPad calls itself a Mac, and no Mac has a touch screen.
  if (/iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1))
    return "This iPad";
  return "This browser";
}

/** A Cake app that is connected to the Cake of another computer. */
export const thisComputer = isMacPlatform ? "This Mac" : "This computer";
