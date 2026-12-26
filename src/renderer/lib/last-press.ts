/**
 * Whether the latest press came from a finger or pencil. One device can have a touch screen and a
 * mouse, so neither its size nor its media queries say which one the person is using.
 */
let touch = false;

export const lastPressWasTouch = () => touch;

export const isTouchPress = (event: Event) =>
  "pointerType" in event && (event.pointerType === "touch" || event.pointerType === "pen");

// On window, so it runs before every document listener that asks. Stores also load without a DOM.
if ("window" in globalThis)
  window.addEventListener("pointerdown", (event) => void (touch = isTouchPress(event)), true);
