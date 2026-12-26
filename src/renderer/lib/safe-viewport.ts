/** The window's edges, and how far the camera cutout and home indicator reach in from them where
 * the app draws to the edges of the screen. */
export function safeViewport() {
  const style = getComputedStyle(document.documentElement);
  const read = (side: string) => Number.parseFloat(style.getPropertyValue(`--safe-${side}`)) || 0;
  const inset = {
    left: read("left"),
    top: read("top"),
    right: read("right"),
    bottom: read("bottom"),
  };
  return {
    inset,
    left: inset.left,
    top: inset.top,
    right: window.innerWidth - inset.right,
    bottom: window.innerHeight - inset.bottom,
  };
}
