import { expect, type Locator, type Page } from "@playwright/test";

/** The top bar of a phone or tablet held upright, which has every view as a tab. */
export const viewTabs = (page: Page) => page.getByRole("group", { name: "Views", exact: true });

/** Shows a list of the Workspace: in its panel, or as the tab it is on an upright touch screen. */
export async function showWorkspaceTab(page: Page, name: RegExp, options?: { tap?: boolean }) {
  const press = (target: Locator) => (options?.tap ? target.tap() : target.click());
  const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
  const toggle = page.locator('[data-slot="shell-workspace-toggle"]');
  await expect(toggle.or(viewTabs(page))).toBeVisible();
  const upright = await viewTabs(page).isVisible();
  if (!upright && (await toggle.getAttribute("aria-expanded")) !== "true") await press(toggle);
  const tabs = upright ? viewTabs(page) : workspace.locator('[data-slot="workspace-tab-strip"]');
  await press(tabs.getByRole("button", { name }));
  await expect(workspace).toBeVisible();
  return workspace;
}

/** Opens the Workspace accessory's Sessions source list through the real shell controls. */
export async function showBrowserSessions(page: Page, options?: { tap?: boolean }) {
  await showWorkspaceTab(page, /^(?:Project|All) Sessions,/, options);
  return page.getByRole("region", { name: /^(?:Project|All) Sessions$/, exact: true });
}

/** Chooses a Project Session from the Sessions source list and waits for it to own the workspace. */
export async function openBrowserSession(
  page: Page,
  sessionId: string,
  options?: { tap?: boolean },
) {
  const sessions = await showBrowserSessions(page, options);
  const row = sessions.locator(`.session-item[data-session-id="${sessionId}"]`).first();
  if (options?.tap) await row.tap();
  else await row.click();
  await expect(page.locator('[data-slot="workspace"]')).toHaveAttribute(
    "data-session-id",
    sessionId,
  );
}

/** What a finger or a small screen would trip over in the current view. */
export function phoneLayoutProblems(page: Page) {
  return page.evaluate(() => {
    const problems: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > innerWidth) problems.push(`page scrolls sideways: ${root.scrollWidth}`);
    const name = (element: Element) =>
      `${element.tagName.toLowerCase()}.${element.className.toString().slice(0, 60)} "${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 50)}"`;
    for (const element of document.querySelectorAll<HTMLElement>(
      'button, select, textarea, input:not([type="hidden"]), [role="button"], [role="option"]',
    )) {
      if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const { left, top, width, height } = element.getBoundingClientRect();
      const [x, y] = [left + width / 2, top + height / 2];
      const hit = (dx: number, dy: number) => {
        const target = document.elementFromPoint(x + dx, y + dy);
        return target !== null && element.contains(target);
      };
      // Covered or scrolled away.
      const front = document.elementFromPoint(x, y);
      if (!front || !(element.contains(front) || front.closest("label")?.contains(element)))
        continue;
      if (
        (width < 40 && !(hit(-19, 0) && hit(19, 0))) ||
        (height < 40 && !(hit(0, -19) && hit(0, 19)))
      )
        problems.push(`${name(element)}: ${Math.round(width)}x${Math.round(height)}`);
      if (left < -1 || left + width > innerWidth + 1) problems.push(`${name(element)}: cut off`);
    }
    return problems;
  });
}

/** The project rail is a drawer behind a menu button on phones. */
export async function browserRail(page: Page, options?: { tap?: boolean }) {
  const menu = page.locator('[data-slot="shell-navigation-toggle"]');
  if ((await menu.isVisible()) && (await menu.getAttribute("aria-expanded")) !== "true")
    await (options?.tap ? menu.tap() : menu.click());
  return page.getByRole("navigation", { name: "Projects and global utilities" });
}
