import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer, request as httpRequest } from "node:http";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { chromium, expect, test, type Page } from "@playwright/test";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";
import { openSession, openSettings } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const openSharing = async (page: Page) => {
  await openSettings(page);
  await page.getByRole("button", { name: "Network & privacy", exact: true }).click();
  await expect(page.getByRole("switch", { name: "Enable browser sharing" })).toBeEnabled();
};

test("desktop Settings shares the existing backend; window closure, reopen, disable and quit preserve ownership", async () => {
  test.setTimeout(60_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-desktop-sharing-"));
  const userData = join(directory, "user-data");
  const home = join(directory, "cake-home");
  const project = join(directory, "project");
  const sessions = cakeWorkspaceSessionDirectory(project, join(home, "pi", "sessions"));
  const id = "00000000-0000-4000-8000-000000000001";
  const timestamp = new Date(0).toISOString();
  const title = "Existing desktop transcript";
  await Promise.all(
    [userData, project, sessions, join(home, "state")].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  );
  await writeFile(
    join(home, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [
        { path: project, name: "Sharing project", addedAt: timestamp, lastOpenedAt: timestamp },
      ],
    }),
  );
  await writeFile(join(userData, "window-state.json"), windowState({ project, sessionId: id }));
  await writeFile(
    join(sessions, ".pi-session-metadata.json"),
    JSON.stringify({ version: 1, sessions: { [id]: { title } } }),
  );
  await writeFile(
    join(sessions, `1970-01-01T00-00-00-000Z_${id}.jsonl`),
    [
      { type: "session", version: 3, id, timestamp, cwd: project },
      {
        type: "message",
        id: "user-entry",
        parentId: null,
        timestamp,
        message: { role: "user", content: [{ type: "text", text: title }], timestamp: 0 },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );
  const application = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: home,
      PI_CODING_AGENT_DIR: join(home, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  const childProcess = application.process();
  const browser = await chromium.launch({ channel: "chromium-headless-shell" });
  try {
    const local = await application.firstWindow();
    local.setDefaultTimeout(15_000);
    // Launch starts in global Cake Chat; open the seeded Session explicitly.
    await openSession(local, title);
    await expect(local.locator(".transcript").getByText(title, { exact: true })).toBeVisible();
    await openSharing(local);
    const toggle = local.getByRole("switch", { name: "Enable browser sharing" });
    await expect(toggle).not.toBeChecked();
    const httpsOrigin = local.getByRole("textbox", {
      name: "Internet address",
      exact: true,
    });
    await httpsOrigin.fill("http://not-https.example");
    await toggle.click();
    await expect(local.locator("#setting-browser-sharing")).toContainText(
      "Expected an exact HTTPS origin",
    );
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeEnabled();
    await httpsOrigin.fill("");
    // A real listener failure remains actionable in Settings and never enables sharing.
    const occupied = createServer();
    await new Promise<void>((resolve) => occupied.listen(0, "127.0.0.1", resolve));
    try {
      const address = occupied.address();
      if (!address || typeof address === "string") throw new Error("Missing occupied port");
      await local.getByLabel("Browser sharing port", { exact: true }).fill(String(address.port));
      await toggle.click();
      await expect(local.locator("#setting-browser-sharing")).toContainText("EADDRINUSE");
      await expect(toggle).not.toBeChecked();
      await expect(toggle).toBeEnabled();
    } finally {
      await new Promise<void>((resolve, reject) =>
        occupied.close((error) => (error ? reject(error) : resolve())),
      );
    }
    await local.getByLabel("Browser sharing port", { exact: true }).fill("0");
    await toggle.click();
    await expect(toggle).toBeChecked();
    const status = local.locator("#setting-browser-sharing").getByRole("status");
    await expect(status).toContainText("http://127.0.0.1:");
    const url = /http:\/\/127\.0\.0\.1:\d+\//.exec(await status.innerText())?.[0];
    expect(url).toBeTruthy();
    if (!url) throw new Error("Missing bound browser address");
    const remote = await browser.newPage();
    remote.setDefaultTimeout(15_000);
    await remote.goto(url);
    await remote.getByRole("button", { name: "Search sessions", exact: true }).click();
    const remoteSession = remote
      .getByRole("dialog", { name: "Search sessions", exact: true })
      .locator(`.session-item[data-session-id="${id}"]`);
    await expect(remoteSession).toBeVisible();
    await remoteSession.click();
    await expect(remote.locator(".transcript").getByText(title, { exact: true })).toBeVisible();
    const message = remote.locator('[data-slot="workspace"] textarea').first();
    await message.click();
    await message.pressSequentially("browser-only draft");
    await expect(message).toBeFocused();
    await expect(message).toHaveValue("browser-only draft");

    // Allocate a second real desktop client AFTER the socket. Logical IDs now differ from
    // native WebContents IDs; verify native menu delivery and survivor cleanup, not just RPC.
    await application.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()
        ?.items.flatMap((entry) => entry.submenu?.items ?? [])
        .find((entry) => entry.label === "New Cake Window");
      if (!item) throw new Error("New Cake Window menu item missing");
      item.click({}, undefined);
    });
    await expect.poll(() => application.windows().length).toBe(2);
    const second = application.windows().find((window) => window !== local);
    if (!second) throw new Error("Second desktop window missing");
    // New windows start in global Cake Chat (40566199).
    await openSettings(second);
    await second.getByRole("button", { name: "Network & privacy", exact: true }).click();
    await expect(second.getByRole("switch", { name: "Enable browser sharing" })).toBeChecked();
    await second.getByRole("button", { name: "Back to chat", exact: true }).click();
    await openSession(second, title);
    await expect(second.locator(".transcript").getByText(title, { exact: true })).toBeVisible();
    await application.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()
        ?.items.flatMap((entry) => entry.submenu?.items ?? [])
        .find((entry) => entry.label === "Toggle Terminal");
      if (!item) throw new Error("Toggle Terminal menu item missing");
      item.click({}, undefined);
    });
    await expect(second.locator('section[aria-label="Terminal"]')).toHaveAttribute(
      "aria-hidden",
      "false",
    );
    await expect(local.locator('section[aria-label="Terminal"]')).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    await openSharing(second);
    const secondWindow = await application.browserWindow(second);
    await secondWindow.evaluate((window) => window.close());
    await expect.poll(() => application.windows().length).toBe(1);
    // The remaining native client's requests and the browser connection still work.
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    // This ownership scenario needs a stable address across toggles. Port zero now
    // correctly remains an automatic-port preference rather than saving the assigned port.
    await local.getByLabel("Browser sharing port", { exact: true }).fill(new URL(url).port);
    await expect
      .poll(async () =>
        remote.request.get(url!).then(
          () => false,
          () => true,
        ),
      )
      .toBe(true);
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect.poll(async () => (await remote.request.get(url!)).status()).toBe(200);

    await application.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.close();
    });
    await expect.poll(() => application.windows().length).toBe(0);
    await expect(remote.locator(".transcript").getByText(title, { exact: true })).toBeVisible();
    expect((await remote.request.get(url)).status()).toBe(200);
    await application.evaluate(({ app }) => app.emit("activate"));
    await expect.poll(() => application.windows().length).toBe(1);
    const reopened = application.windows()[0];
    if (!reopened) throw new Error("Window did not reopen");
    reopened.setDefaultTimeout(15_000);
    // A reopened window starts in global Cake Chat (40566199).
    await openSettings(reopened);
    await reopened.getByRole("button", { name: "Network & privacy", exact: true }).click();
    const reopenedToggle = reopened.getByRole("switch", { name: "Enable browser sharing" });
    await expect(reopenedToggle).toBeChecked();
    await expect(reopened.locator("#setting-browser-sharing").getByRole("status")).toContainText(
      url,
    );
    await reopenedToggle.click();
    await expect(reopenedToggle).not.toBeChecked();
    await expect
      .poll(async () =>
        remote.request.get(url!).then(
          () => false,
          () => true,
        ),
      )
      .toBe(true);
    await expect(message).toHaveValue("browser-only draft");
    await reopenedToggle.click();
    await expect(reopenedToggle).toBeChecked();
    await expect.poll(async () => (await remote.request.get(url!)).status()).toBe(200);
    await expect(remote.getByText(title, { exact: true }).last()).toBeVisible();
    await expect(message).toHaveValue("browser-only draft");
    await application.close();
    await expect
      .poll(async () =>
        remote.request.get(url!).then(
          () => false,
          () => true,
        ),
      )
      .toBe(true);
    expect(childProcess.exitCode).toBe(0);
  } finally {
    await browser.close();
    if (childProcess.exitCode === null) await application.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("sharing an internet address saves approved Google accounts, shows its QR code, and lets nobody in without a sign-in", async () => {
  test.setTimeout(60_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-google-sharing-"));
  const home = join(directory, "home");
  const reserve = createServer();
  await new Promise<void>((resolve) => reserve.listen(0, "127.0.0.1", resolve));
  const address = reserve.address();
  if (!address || typeof address === "string") throw new Error("Expected local TCP port");
  await new Promise<void>((resolve) => reserve.close(() => resolve()));
  const application = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: join(directory, "user-data"),
      CAKE_HOME: home,
      PI_CODING_AGENT_DIR: join(home, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  try {
    const page = await application.firstWindow();
    await openSharing(page);
    await page.getByLabel("Browser sharing port", { exact: true }).fill(String(address.port));
    await page
      .getByLabel("Internet address", { exact: true })
      .fill("https://laptop.tailnet.ts.net");
    await page.getByRole("switch", { name: "Google sign-in" }).click();
    const clientId = page.getByRole("textbox", { name: "Google web client ID" });
    await clientId.fill("personal.apps.googleusercontent.com");
    const accounts = page.getByRole("textbox", { name: "Allowed Google accounts" });
    await accounts.fill("owner@gmail.com\nguest@gmail.com");
    await expect(accounts).toHaveValue("owner@gmail.com\nguest@gmail.com");
    await page.getByRole("button", { name: "Save allowed accounts" }).click();
    const approval = page.getByRole("alertdialog");
    await expect(approval.getByRole("listitem")).toHaveText(["owner@gmail.com", "guest@gmail.com"]);
    await approval.getByRole("button", { name: "Give full access", exact: true }).click();
    await expect(approval).toBeHidden();
    await page.getByRole("switch", { name: "Enable browser sharing" }).click();
    await expect(page.getByRole("switch", { name: "Enable browser sharing" })).toBeChecked();
    await expect(page.getByRole("textbox", { name: "Remote access URL" })).toHaveValue(
      "https://laptop.tailnet.ts.net/",
    );
    const qr = page.getByRole("img", { name: "Scan to open Cake" });
    await expect(qr).toBeVisible();
    await expect(qr).toHaveJSProperty("naturalWidth", 224);
    await expect(clientId).toBeDisabled();
    // The Wi-Fi-style rail control must expose the same URL-only QR, not just Settings. Settings
    // is a full-window view without the rail, so return to chat first.
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await page
      .getByRole("navigation", { name: "Projects and global utilities" })
      .getByRole("button", { name: /^Browser sharing: Online/ })
      .click();
    const panel = page.getByRole("dialog", { name: "Browser sharing" });
    const toolbarQr = panel.getByRole("img", { name: "Scan to open Cake" });
    await expect(toolbarQr).toBeVisible();
    await expect(toolbarQr).toHaveJSProperty("naturalWidth", 224);
    await expect(toolbarQr).toHaveAttribute("src", (await qr.first().getAttribute("src"))!);
    await expect(panel).toContainText("https://laptop.tailnet.ts.net/");
    await expect(panel).toContainText("Everybody has to sign in");
    await expect(panel).toContainText("has not checked that this address is reachable");
    await page.keyboard.press("Escape");
    await openSharing(page);
    await accounts.fill("owner@gmail.com");
    await page.getByRole("button", { name: "Save allowed accounts" }).click();
    await expect(accounts).toHaveValue("owner@gmail.com");
    await expect(page.getByRole("switch", { name: "Enable browser sharing" })).toBeChecked();
    const toggle = page.getByRole("switch", { name: "Enable browser sharing" });
    const status = (headers: Record<string, string>) =>
      new Promise<number | undefined>((resolve, reject) => {
        httpRequest(
          {
            hostname: "127.0.0.1",
            port: address.port,
            headers: { Host: "laptop.tailnet.ts.net", ...headers },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode);
          },
        )
          .once("error", reject)
          .end();
      });
    const funnel = { "X-Forwarded-For": "203.0.113.9", "Tailscale-Funnel-Request": "?1" };
    expect(await status(funnel)).toBe(303);
    await toggle.click();
    await expect(toggle).not.toBeChecked();

    // Without Google and passkeys nobody gets in, also not through Tailscale Serve.
    await page.getByRole("switch", { name: "Google sign-in" }).click();
    await toggle.click();
    const warning = page.getByRole("alertdialog", { name: "Turn off Google sign-in?" });
    await expect(warning).toContainText("nobody can sign in until you add a device");
    await warning.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await warning.getByRole("button", { name: "Turn off Google", exact: true }).click();
    await expect(toggle).toBeChecked();
    await expect(page.locator("#setting-browser-sharing")).toContainText("Nobody can sign in yet");
    expect(await status(funnel)).toBe(303);
    expect(await status({ "X-Forwarded-For": "100.101.102.103" })).toBe(303);

    const passkeys = page.getByRole("region", { name: "Passkeys" });
    await passkeys.getByRole("button", { name: "Add a device" }).click();
    const adding = page.getByRole("dialog", { name: "Add a device" });
    const code = adding.getByRole("img", { name: "Code that adds one device" });
    await expect(code).toHaveJSProperty("naturalWidth", 224);
    const first = await code.getAttribute("src");
    await adding.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(adding).toBeHidden();
    await passkeys.getByRole("button", { name: "Add a device" }).click();
    await expect(code).toBeVisible();
    expect(await code.getAttribute("src")).not.toBe(first);
    await adding.getByRole("button", { name: "Cancel", exact: true }).click();
  } finally {
    await application.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a fresh desktop process restores the last successful sharing choice and connection preferences", async () => {
  test.setTimeout(120_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-sharing-restart-"));
  const userData = join(directory, "user-data");
  const home = join(directory, "home");
  const launch = () =>
    electron.launch({
      args: [repositoryRoot],
      cwd: repositoryRoot,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: home,
        PI_CODING_AGENT_DIR: join(home, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
  let application: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    application = await launch();
    const first = await application.firstWindow();
    await openSharing(first);
    await first.getByRole("textbox", { name: "Browser sharing port", exact: true }).fill("0");
    await first
      .getByRole("textbox", { name: "Browser sharing bind address", exact: true })
      .fill("127.0.0.2");
    await first
      .getByRole("textbox", { name: "Internet address", exact: true })
      .fill("https://laptop.tailnet.ts.net:8443");
    // Also exercise the window snapshot's debounce at the real quit boundary.
    await first.getByRole("button", { name: "Appearance", exact: true }).click();
    await first.getByRole("button", { name: "Dark", exact: true }).click();
    // No enable, debounce delay or explicit save before an orderly quit.
    await application.close();
    const relaunch = async () => {
      application = await launch();
      const page = await application.firstWindow();
      // A saved window snapshot may restore the Settings cover, otherwise open it.
      const open = page.getByRole("button", { name: "Settings", exact: true });
      const network = page.getByRole("button", { name: "Network & privacy", exact: true });
      await expect(network.or(open).first()).toBeVisible();
      if (await open.isVisible()) await open.click();
      await network.click();
      return page;
    };
    const fresh = await relaunch();
    await expect(fresh.getByRole("textbox", { name: "Internet address", exact: true })).toHaveValue(
      "https://laptop.tailnet.ts.net:8443",
    );
    await expect(
      fresh.getByRole("textbox", { name: "Browser sharing bind address", exact: true }),
    ).toHaveValue("127.0.0.2");
    await expect(
      fresh.getByRole("textbox", { name: "Browser sharing port", exact: true }),
    ).toHaveValue("0");
    await expect(fresh.getByRole("switch", { name: "Enable browser sharing" })).not.toBeChecked();
    await fresh.getByRole("button", { name: "Appearance", exact: true }).click();
    await expect(fresh.getByRole("button", { name: "Dark", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await fresh.getByRole("button", { name: "Network & privacy", exact: true }).click();
    await fresh.getByLabel("Internet address", { exact: true }).fill("");
    await fresh.getByLabel("Browser sharing bind address", { exact: true }).fill("127.0.0.1");
    const toggle = (page: Page) => page.getByRole("switch", { name: "Enable browser sharing" });
    await toggle(fresh).click();
    await fresh
      .getByRole("alertdialog")
      .getByRole("button", { name: "Share without sign-in", exact: true })
      .click();
    await expect(toggle(fresh)).toBeChecked();
    await application.close();

    const restored = await relaunch();
    await expect(toggle(restored)).toBeChecked();
    const status = restored.locator("#setting-browser-sharing").getByRole("status");
    await expect(status).toContainText("http://127.0.0.1:");
    const url = (await status.innerText()).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
    if (!url) throw new Error("Expected a restored loopback listener");
    expect((await restored.request.get(url)).status()).toBe(200);
    await toggle(restored).click();
    await expect(toggle(restored)).not.toBeChecked();
    await application.close();
    const offline = await relaunch();
    await expect(toggle(offline)).toBeEnabled();
    await expect(toggle(offline)).not.toBeChecked();

    // Hold a saved address on restart. The owner can cancel before it becomes available.
    const port = new URL(url).port;
    await offline.getByLabel("Browser sharing port", { exact: true }).fill(port);
    await toggle(offline).click();
    await expect(toggle(offline)).toBeChecked();
    await application.close();
    const blocker = createServer();
    await new Promise<void>((resolve, reject) => {
      blocker.once("error", reject);
      blocker.listen(Number(port), "127.0.0.1", resolve);
    });
    try {
      const retry = await relaunch();
      await expect(retry.getByText(/Retrying every two seconds/)).toBeVisible();
      await expect(toggle(retry)).toBeChecked();
      await retry.getByRole("button", { name: "Back to chat", exact: true }).click();
      await retry.getByRole("button", { name: "Browser sharing: Error" }).first().click();
      const menu = retry.getByRole("dialog", { name: "Browser sharing" });
      await expect(menu.getByText(/Retrying every two seconds/)).toBeVisible();
      await menu.screenshot({
        path: join(repositoryRoot, ".visual-captures", "browser-sharing-retry.png"),
      });
      await menu.getByRole("button", { name: "Go offline" }).click();
      await expect(menu.getByRole("button", { name: "Go online" })).toBeVisible();
      await application.close();
    } finally {
      blocker.close();
    }
    const cancelled = await relaunch();
    await expect(toggle(cancelled)).toBeEnabled();
    await expect(toggle(cancelled)).not.toBeChecked();
  } finally {
    if (application?.process().exitCode === null) await application.close();
    await rm(directory, { recursive: true, force: true });
  }
});
