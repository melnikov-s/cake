import type { VoiceDevice, VoiceModeOver } from "../../contracts/speech/voice-mode-data";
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

/** The device that has voice mode, as another one calls it. Two windows can be on one device. */
export function otherVoiceDevice(device: VoiceDevice, here: VoiceDevice) {
  const names = { mac: "Mac", ipad: "iPad", iphone: "iPhone", browser: "Browser" };
  if (device !== here) return names[device];
  if (device === "mac") return "Another window";
  return device === "browser" ? "Another browser" : `Another ${names[device]}`;
}

const endedFrom = (device: VoiceDevice, here: VoiceDevice) =>
  device === "mac" && here === "mac" ? "in another Cake window" : voiceDeviceNames[device];

/** What a device says when its voice mode is over and its user did not end it there. */
export function voiceOverMessage(over: VoiceModeOver, here: VoiceDevice) {
  if (over.reason === "lost")
    return "Voice mode ended because this device had no contact with Cake.";
  return over.reason === "started"
    ? `Voice mode ended because it started ${voiceDeviceNames[over.by]}.`
    : `Voice mode was ended ${endedFrom(over.by, here)}.`;
}
