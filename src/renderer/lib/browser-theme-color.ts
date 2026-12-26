import { subscribeToThemeChanges } from "./resolved-color-theme";

/** Colors the browser's own bars, or the phone's status bar, like Cake's title bar. The page's
 * tags only know the system's color scheme; Cake's theme can differ from it. */
export function observeBrowserThemeColor() {
  const tags = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  const update = () => {
    for (const tag of tags) {
      tag.style.color = "var(--chassis)";
      tag.content = getComputedStyle(tag).color;
    }
  };
  update();
  return subscribeToThemeChanges(update);
}
