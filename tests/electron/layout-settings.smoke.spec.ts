import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import {
  defaultSpeechInputPreferences,
  speechInputControls,
} from "../../src/utils/speech-input-settings";
import { expect, test } from "./fixtures/shared-cake";

test.describe.configure({ mode: "parallel" });

const repository = resolve(import.meta.dirname, "../..");
const args = ["--force-device-scale-factor=1"];

for (const theme of ["dark", "light"] as const) {
  test(`MCP settings keep long server text and all six actions readable without overflow (${theme})`, async ({
    openCake,
  }) => {
    const scenario = findVisualCaptureScenario("mcp-settings-layout")!;
    const { application, page, paths } = await openCake({
      args,
      seed: (paths) => scenario.seed(paths, theme),
    });
    const configPath = join(paths.cakeHome, "pi", "mcp.json");
    const originalConfig = await readFile(configPath, "utf8");
    await scenario.prepare(page, "default", application);
    const section = page.getByRole("region", { name: "MCP configuration", exact: true });
    const rows = section.getByRole("group", { name: /^MCP server / });
    await expect(rows).toHaveCount(2);
    // Screenshot-like content width, then progressively narrower settings panes.
    for (const width of [1360, 900, 760]) {
      await application.evaluate(({ BrowserWindow }, width) => {
        BrowserWindow.getAllWindows()[0]!.setContentSize(width, 900);
      }, width);
      await page.waitForFunction((width) => innerWidth === width, width);
      await expect(section).toBeVisible();
      const geometry = await rows.evaluateAll((elements) =>
        elements.map((row) => {
          const layout = row.firstElementChild!;
          const text = layout.firstElementChild!;
          const actions = layout.lastElementChild!;
          const bounds = row.getBoundingClientRect();
          const textBounds = text.getBoundingClientRect();
          const actionBounds = actions.getBoundingClientRect();
          const buttons = [...actions.querySelectorAll("button")];
          return {
            textHasRoom: textBounds.width >= Math.min(320, bounds.width - 32),
            actionsClearOfText:
              actionBounds.top >= textBounds.bottom || actionBounds.left >= textBounds.right,
            noOverflow: row.scrollWidth <= row.clientWidth,
            buttonsContained: buttons.every((button) => {
              const box = button.getBoundingClientRect();
              return (
                box.left >= bounds.left &&
                box.right <= bounds.right &&
                box.top >= actionBounds.top &&
                box.bottom <= actionBounds.bottom &&
                button.scrollWidth <= button.clientWidth
              );
            }),
            buttonsDoNotOverlap: buttons.every((button, index) => {
              const box = button.getBoundingClientRect();
              return buttons.slice(index + 1).every((other) => {
                const next = other.getBoundingClientRect();
                return (
                  box.right <= next.left ||
                  next.right <= box.left ||
                  box.bottom <= next.top ||
                  next.bottom <= box.top
                );
              });
            }),
            count: buttons.length,
            enabled: buttons.map((button) => !button.disabled),
          };
        }),
      );
      for (const row of geometry) {
        expect(row).toEqual({
          textHasRoom: true,
          actionsClearOfText: true,
          noOverflow: true,
          buttonsContained: true,
          buttonsDoNotOverlap: true,
          count: 3,
          enabled: [true, true, true],
        });
      }
      expect(await section.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      expect(
        await page
          .locator("#settings-content-scroll")
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
      ).toBe(true);
    }
    expect(await readFile(configPath, "utf8")).toBe(originalConfig);
  });
}

for (const theme of ["dark", "light"] as const) {
  test(`speech input stays cohesive and responsive with keyboard controls and persisted values (${theme})`, async ({
    openCake,
  }) => {
    const scenario = findVisualCaptureScenario("speech-input-settings")!;
    const { application, page, paths } = await openCake({
      args,
      seed: (paths) => scenario.seed(paths, theme),
    });
    await scenario.prepare(page, "collapsed", application);
    const section = page.getByRole("region", { name: "Speech input", exact: true });
    const disclosure = section.getByRole("button", { name: "Advanced speech input" });
    const advanced = section.getByRole("region", { name: "Advanced speech input" });
    const sensitivity = section.getByRole("slider", { name: "Speech detection sensitivity" });
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(disclosure).toHaveAttribute("aria-controls", "advanced-voice-settings");
    await expect(advanced).toHaveCount(0);
    await expect(sensitivity).toBeVisible();
    const speakerFilter = page.getByRole("button", { name: "Only my voice", exact: true });
    await expect(speakerFilter).toHaveAttribute("aria-pressed", "false");
    await speakerFilter.press("Space");
    await expect(speakerFilter).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Add voice sample" }).click();
    const voices = page.locator("#setting-dictation-voices");
    await expect(voices.getByRole("button", { name: "Record sample" })).toBeVisible();
    await voices.screenshot({
      path: join(repository, ".visual-captures", `voice-enrollment-${theme}.png`),
    });
    await voices.getByRole("button", { name: "Cancel" }).click();
    await disclosure.focus();
    await disclosure.press("Enter");
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect(advanced).toBeVisible();
    // Shows the other controls of an interruption.
    const interruptions = advanced.getByRole("switch", { name: "Let speech interrupt answers" });
    await expect(interruptions).not.toBeChecked();
    await interruptions.click();
    const continuation = advanced.getByRole("slider", { name: "Speech continuation threshold" });
    await continuation.focus();
    await continuation.press("Shift+Tab");
    await expect(disclosure).toBeFocused();
    await continuation.focus();
    await continuation.press("Home");
    await expect(continuation).toHaveValue("0.05");
    await sensitivity.press("ArrowRight");
    await expect(sensitivity).toHaveValue("0.65");
    await expect(sensitivity).toHaveAttribute("aria-valuetext", "65%");
    await expect(sensitivity).toHaveAccessibleDescription(/Dictation and voice mode/);
    await expect(continuation).toHaveAttribute("max", "0.65");

    for (const width of [1280, 900, 800, 760]) {
      await application.evaluate(({ BrowserWindow }, width) => {
        BrowserWindow.getAllWindows()[0]!.setContentSize(width, 1100);
      }, width);
      await page.waitForFunction((width) => innerWidth === width, width);
      const geometry = await section.evaluate((element) => {
        const heading = element.querySelector("h3")!;
        const trigger = element.querySelector<HTMLButtonElement>("#advanced-voice-title")!;
        const region = element.querySelector("#advanced-voice-settings")!;
        const headingText = document.createRange();
        headingText.selectNodeContents(heading);
        const rows = [...element.querySelectorAll<HTMLInputElement>('input[type="range"]')].map(
          (slider) => {
            const controls = slider.parentElement!;
            const row = controls.parentElement!;
            const text = row.firstElementChild!;
            const bounds = row.getBoundingClientRect();
            const controlBounds = controls.getBoundingClientRect();
            const textBounds = text.getBoundingClientRect();
            const value = controls.querySelector("span")!.getBoundingClientRect();
            return {
              left: controlBounds.left,
              right: controlBounds.right,
              contained: controlBounds.left >= bounds.left && controlBounds.right <= bounds.right,
              noOverflow: [row, controls, text].every(
                (node) => node.scrollWidth <= node.clientWidth,
              ),
              valueAligned: Math.abs(value.right - controlBounds.right) < 1,
              stacked: controlBounds.top >= textBounds.bottom,
            };
          },
        );
        return {
          headingSingleLine: headingText.getBoundingClientRect().height < 20,
          headingAboveDisclosure:
            heading.getBoundingClientRect().bottom < trigger.getBoundingClientRect().top,
          sensitivityAboveDisclosure:
            element.querySelector('input[type="range"]')!.getBoundingClientRect().bottom <
            trigger.getBoundingClientRect().top,
          sharedPanel: region.parentElement === trigger.parentElement,
          noOverflow: element.scrollWidth <= element.clientWidth,
          rows,
        };
      });
      expect(geometry.headingSingleLine).toBe(true);
      expect(geometry.headingAboveDisclosure).toBe(true);
      expect(geometry.sensitivityAboveDisclosure).toBe(true);
      expect(geometry.sharedPanel).toBe(true);
      expect(geometry.noOverflow).toBe(true);
      expect(geometry.rows).toHaveLength(speechInputControls.length);
      for (const row of geometry.rows) {
        expect(row.contained).toBe(true);
        expect(row.noOverflow).toBe(true);
        expect(row.valueAligned).toBe(true);
        expect(row.stacked).toBe(width <= 800);
        expect(row.left).toBeCloseTo(geometry.rows[0]!.left, 0);
        expect(row.right).toBeCloseTo(geometry.rows[0]!.right, 0);
      }
    }

    await disclosure.focus();
    await disclosure.press("Space");
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(disclosure).toBeFocused();
    await expect(advanced).toHaveCount(0);
    await expect(sensitivity).toHaveValue("0.65");
    await disclosure.press("Enter");
    await expect(continuation).toHaveValue("0.05");
    const shortCommands = advanced.getByRole("switch", {
      name: "Allow short interruption commands",
    });
    await expect(shortCommands).toHaveAccessibleDescription(/Voice mode only/);
    await shortCommands.focus();
    await shortCommands.press("Space");
    await expect(shortCommands).not.toBeChecked();
    const preferences = async () => {
      const snapshot = JSON.parse(
        await readFile(join(paths.userData, "window-state.json"), "utf8"),
      );
      return snapshot.data?.children?.speechInputSettingsStore?.state?.preferences;
    };
    await expect.poll(preferences).toEqual({
      ...defaultSpeechInputPreferences,
      dictationVoiceIds: ["me"],
      speechStartThreshold: 0.65,
      speechContinueThreshold: 0.05,
      interruptions: true,
      shortCommands: false,
    });
    await advanced.getByRole("button", { name: "Reset speech input settings" }).click();
    await expect(interruptions).not.toBeChecked();
    await expect
      .poll(preferences)
      .toEqual({ ...defaultSpeechInputPreferences, dictationVoiceIds: ["me"] });
    await interruptions.click();
    for (const control of speechInputControls) {
      await expect(section.getByRole("slider", { name: control.label, exact: true })).toHaveValue(
        String(defaultSpeechInputPreferences[control.key]),
      );
    }
    await expect(shortCommands).toBeChecked();
    await expect(speakerFilter).toHaveAttribute("aria-pressed", "true");
    expect(
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused()),
      ),
    ).toBe(true);
  });
}

for (const theme of ["light", "dark"] as const) {
  for (const [name, state] of [
    ["nested-tool-activity", "script"],
    ["mcp-settings-layout", "default"],
    ["project-custom-instructions", "browser"],
    ["assistant-markdown-code", "default"],
  ] as const) {
    test(`small UI text is readable and scales in ${name} (${theme})`, async ({ openCake }) => {
      test.setTimeout(60_000);
      const scenario = findVisualCaptureScenario(name)!;
      const { application, page } = await openCake({
        args,
        seed: (paths) => scenario.seed(paths, theme),
      });
      await scenario.prepare(page, state, application);
      for (const width of [1280, 800]) {
        await application.evaluate(({ BrowserWindow }, width) => {
          BrowserWindow.getAllWindows()[0]!.setContentSize(width, 1000);
        }, width);
        await page.waitForFunction((width) => innerWidth === width, width);
        for (const scale of [100, 125]) {
          await page.evaluate((scale) => {
            document.documentElement.style.fontSize = `${scale}%`;
          }, scale);
          await expect
            .poll(() =>
              page.evaluate(() => {
                const floor =
                  Number.parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.875;
                const undersized: string[] = [];
                let count = 0;
                const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                while (walker.nextNode()) {
                  const text = walker.currentNode;
                  const parent = text.parentElement;
                  if (!parent || !text.textContent?.trim() || !(parent instanceof HTMLElement))
                    continue;
                  const style = getComputedStyle(parent);
                  if (style.visibility !== "visible") continue;
                  const range = document.createRange();
                  range.selectNode(text);
                  const rect = range.getBoundingClientRect();
                  if (
                    !rect.width ||
                    !rect.height ||
                    rect.bottom <= 0 ||
                    rect.top >= innerHeight ||
                    rect.right <= 0 ||
                    rect.left >= innerWidth
                  )
                    continue;
                  count++;
                  // The only sanctioned sub-floor size, as in tests/app/renderer/typography.test.ts:
                  // a numbered icon button's aria-hidden corner count bubble (49244c03), whose
                  // exact count is in the button's accessible name.
                  const countBubble =
                    parent.matches('[data-slot="count-badge"]') &&
                    parent.closest('[aria-hidden="true"]') !== null &&
                    parent
                      .closest('[data-slot="count-badge-anchor"]')
                      ?.classList.contains("absolute") === true;
                  if (!countBubble && Number.parseFloat(style.fontSize) < floor - 0.1) {
                    undersized.push(
                      `${parent.tagName}: ${text.textContent.trim().slice(0, 60)} (${style.fontSize})`,
                    );
                  }
                  const before = getComputedStyle(parent, "::before");
                  if (
                    before.content !== "none" &&
                    before.content !== "normal" &&
                    Number.parseFloat(before.fontSize) < floor - 0.1
                  ) {
                    undersized.push(`line number: ${before.fontSize}`);
                  }
                }
                return { count, undersized };
              }),
            )
            .toMatchObject({ undersized: [] });
          const metrics = await scenario.region(page, state).evaluate((region) => ({
            fits: region.scrollWidth <= region.clientWidth + 1,
            textCount: region.textContent?.trim().length ?? 0,
            clippedControls: [...region.querySelectorAll("button")]
              .filter((button) => {
                if (!button.innerText.trim() || !button.getClientRects().length) return false;
                // Exclude intentional horizontally truncated labels; catch vertical clipping.
                return button.scrollHeight > button.clientHeight + 1;
              })
              .map((button) => button.innerText),
          }));
          expect(metrics.textCount).toBeGreaterThan(0);
          expect(metrics.fits, JSON.stringify({ width, scale, ...metrics })).toBe(true);
          expect(metrics.clippedControls).toEqual([]);
        }
      }
      expect(
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().every(
            (window) => !window.isVisible() && !window.isFocused(),
          ),
        ),
      ).toBe(true);
    });
  }
}
