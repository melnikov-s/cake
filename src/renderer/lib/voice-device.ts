import type { VoiceDevice } from "../../contracts/speech/voice-mode-data";
import { browserDeviceName } from "./device-name";

/** What other devices call this one. */
export function voiceDevice(browserHost: boolean): VoiceDevice {
  if (!browserHost) return "mac";
  const name = browserDeviceName(navigator);
  return name === "This iPad" ? "ipad" : name === "This iPhone" ? "iphone" : "browser";
}

export const voiceDeviceNames = {
  mac: "on your Mac",
  ipad: "on your iPad",
  iphone: "on your iPhone",
  browser: "in another browser",
} satisfies Record<VoiceDevice, string>;
