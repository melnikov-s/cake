// Gives the loading screen this device's own light or dark mode and theme before anything is
// painted. The app saves them, see persistence/device-appearance.ts. Without this, the page only
// knows the system's mode. Browsers keep this file for a year, so its name has the hash of its
// content, and first-paint.test.ts says the new one after a change.
(() => {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem("cake.browser.first-paint.v1"));
  } catch {
    return;
  }
  if (!saved) return;
  let { mode } = saved;
  if (saved.schedule) {
    const now = new Date();
    const [current, start, end] = [
      `${now.getHours()}`.padStart(2, "0") + ":" + `${now.getMinutes()}`.padStart(2, "0"),
      ...saved.schedule,
    ];
    const dark =
      start <= end ? current >= start && current < end : current >= start || current < end;
    mode = dark ? "dark" : "light";
  } else if (mode === "system")
    mode = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  const colors = saved[mode];
  document.documentElement.dataset.theme = mode;
  for (const rule of document.querySelector("style").sheet.cssRules) {
    if (rule.media?.mediaText.includes("prefers-color-scheme"))
      rule.media.mediaText = mode === "dark" && !colors ? "all" : "not all";
    if (colors && rule.selectorText === ".page-loading")
      for (const [name, value] of Object.entries(colors)) rule.style.setProperty(name, value);
  }
  const tags = [...document.querySelectorAll('meta[name="theme-color"]')];
  const own = tags.find((tag) => tag.getAttribute("media").includes(mode)).content;
  for (const tag of tags) {
    if (colors) tag.style.color = colors["--chassis"];
    tag.content = colors ? getComputedStyle(tag).color : own;
  }
})();
