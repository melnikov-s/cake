import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { openSettings } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const origin = "https://laptop.tailnet.ts.net";
const safari =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

async function freePort() {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local TCP port");
  await new Promise<void>((done) => server.close(() => done()));
  return address.port;
}

/** Google's signature check is the one thing that can't run here. */
const trustTestTokens = (application: ElectronApplication) =>
  application.evaluate((_electron, root) => {
    const { createRequire } = process.getBuiltinModule("node:module");
    const { OAuth2Client } = createRequire(`${root}/package.json`)("google-auth-library");
    OAuth2Client.prototype.verifyIdToken = async ({ idToken }: { idToken: string }) => ({
      getPayload: () => JSON.parse(idToken),
    });
  }, repositoryRoot);

function send(port: number, path: string, headers: Record<string, string>, body?: string) {
  return new Promise<{ status: number; body: string; cookies: string[] }>((done, fail) => {
    const request = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: body === undefined ? "GET" : "POST",
        headers: { Host: new URL(origin).host, ...headers },
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (data: string) => (text += data));
        response.on("end", () =>
          done({
            status: response.statusCode ?? 0,
            body: text,
            cookies: response.headers["set-cookie"] ?? [],
          }),
        );
      },
    );
    request.once("error", fail);
    request.end(body);
  });
}

/** Answers with the session cookie, or nothing when Cake refused. */
async function signIn(port: number, email: string, userAgent = safari) {
  const { body, cookies: begun } = await send(port, "/auth/login", {});
  const state = begun.find((cookie) => cookie.startsWith("__Host-cake-login="))?.split(";")[0];
  const nonce = /data-nonce="([\w-]+)"/.exec(body)?.[1] ?? "";
  const { cookies } = await send(
    port,
    "/auth/google/callback",
    {
      Origin: "null",
      "User-Agent": userAgent,
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: `${state}; g_csrf_token=csrf`,
    },
    new URLSearchParams({
      credential: JSON.stringify({ sub: email, email, email_verified: true, nonce }),
      g_csrf_token: "csrf",
    }).toString(),
  );
  return cookies.find((cookie) => cookie.startsWith("__Host-cake-session="))?.split(";")[0];
}

test("the desktop app shows who signed in, signs them out and allows new sign-ins again", async () => {
  test.setTimeout(60_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-signed-in-browsers-"));
  const home = join(directory, "home");
  const port = await freePort();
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
    await trustTestTokens(application);
    const page = await application.firstWindow();
    page.setDefaultTimeout(15_000);
    await openSettings(page);
    await page.getByRole("button", { name: "Network & privacy", exact: true }).click();
    const list = page.getByRole("region", { name: "Signed-in browsers" });
    const share = page.getByRole("switch", { name: "Enable browser sharing" });
    await expect(share).toBeEnabled();
    await expect(list).toHaveCount(0);
    await page.getByLabel("Browser sharing port", { exact: true }).fill(String(port));
    await page.getByLabel("Internet address", { exact: true }).fill(origin);
    await page.getByRole("switch", { name: "Google sign-in" }).click();
    await page
      .getByRole("textbox", { name: "Google web client ID" })
      .fill("personal.apps.googleusercontent.com");
    await page.getByRole("textbox", { name: "Allowed Google accounts" }).fill("owner@gmail.com");
    await share.click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Give full access", exact: true })
      .click();
    await expect(share).toBeChecked();
    await expect(list.getByText("No browser is signed in.")).toBeVisible();

    const cookie = await signIn(port, "owner@gmail.com");
    expect(cookie).toBeDefined();
    expect(await signIn(port, "stranger@gmail.com")).toBeUndefined();
    await expect(list.getByText("Safari on iPhone")).toBeVisible();
    await expect(list.getByText("Not connected")).toBeVisible();
    await expect(list.getByText("This browser")).toHaveCount(0);
    await list.screenshot({
      path: join(repositoryRoot, ".visual-captures", "sharing-disconnected-browser.png"),
    });
    await list.getByRole("button", { name: "Recent sign-ins" }).click();
    await expect(list.getByText("Refused: account not approved")).toBeVisible();

    await list.getByRole("button", { name: "Sign out Safari on iPhone" }).click();
    const question = page.getByRole("alertdialog", { name: "Sign out Safari on iPhone?" });
    await question.getByRole("checkbox", { name: "Also stop new sign-ins" }).check();
    await question.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(question).toHaveCount(0);
    await expect(list.getByText("No browser is signed in.")).toBeVisible();
    expect((await send(port, "/auth/session", { Cookie: cookie! })).status).toBe(401);
    expect(await signIn(port, "owner@gmail.com")).toBeUndefined();

    await list.getByRole("button", { name: "Allow again" }).click();
    await expect(list.getByText("New sign-ins are stopped")).toHaveCount(0);
    expect(await signIn(port, "owner@gmail.com")).toBeDefined();
    await expect(list.getByText("Safari on iPhone")).not.toHaveCount(0);
  } finally {
    await application.close();
    await rm(directory, { recursive: true, force: true });
  }
});
