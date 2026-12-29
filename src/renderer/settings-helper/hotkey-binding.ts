import { isMacPlatform } from "../lib/platform";

const modifierNames = new Map([
  ["mod", "Mod"],
  ["cmd", "Mod"],
  ["command", "Mod"],
  ["⌘", "Mod"],
  ["meta", "Mod"],
  ["ctrl", isMacPlatform ? "Ctrl" : "Mod"],
  ["control", isMacPlatform ? "Ctrl" : "Mod"],
  ["⌃", isMacPlatform ? "Ctrl" : "Mod"],
  ["alt", "Alt"],
  ["option", "Alt"],
  ["opt", "Alt"],
  ["⌥", "Alt"],
  ["shift", "Shift"],
  ["⇧", "Shift"],
]);
const order = ["Mod", "Ctrl", "Alt", "Shift"];
const namedKeys =
  "Enter Space Tab Home End PageUp PageDown ArrowUp ArrowDown ArrowLeft ArrowRight".split(" ");
const functionKey = /^F(?:[1-9]|1[0-2])$/;

/** The form the recorder stores, from what a model writes. Undefined if no key press gives it. */
export function parseHotkeyBinding(text: string): string | undefined {
  if (text === "AltLeft" || text === "AltRight") return text;
  const parts = text
    .trim()
    .split(/\s*\+\s*|\s+/)
    .filter(Boolean);
  const last = parts.pop();
  if (!last) return undefined;
  const modifiers = parts.map((part) => modifierNames.get(part.toLowerCase()));
  if (modifiers.includes(undefined)) return undefined;
  const key =
    last.length === 1
      ? last.toUpperCase()
      : [...namedKeys, `F${last.slice(1)}`].find(
          (name) => name.toLowerCase() === last.toLowerCase(),
        );
  if (!key || modifierNames.has(last.toLowerCase())) return undefined;
  if (last.length > 1 && !namedKeys.includes(key) && !functionKey.test(key)) return undefined;
  // Without one of these, the shortcut would take a key away from typing.
  const reserved = modifiers.some((modifier) => modifier !== "Shift");
  if (!reserved && !functionKey.test(key)) return undefined;
  return [...order.filter((modifier) => modifiers.includes(modifier)), key].join("+");
}
