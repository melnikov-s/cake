import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  failurePage,
  passkeySetupPage,
  signInPage,
  signInPageColors,
} from "../../../../src/services/remote-access/signInPages";

const challenge = { publicKey: { challenge: "challenge" }, returnTo: "/" };
const withGoogle = () =>
  signInPage({
    ...challenge,
    google: {
      clientId: 'client"><script>',
      origin: "https://laptop.tailnet.ts.net",
      nonce: "login-nonce",
      styleNonce: "style-nonce",
    },
  });
const pages = () => [
  withGoogle(),
  signInPage(challenge),
  passkeySetupPage,
  failurePage("rejected"),
];

it("uses the same colors as Cake's light and dark themes", () => {
  const css = readFileSync("src/renderer/styles.css", "utf8");
  for (const theme of ["light", "dark"] as const) {
    const block = css.slice(css.indexOf(`:root[data-theme="${theme}"]`)).split("}")[0];
    for (const [name, value] of Object.entries(signInPageColors[theme]))
      expect(block).toContain(`\n  --${name}: ${value};`);
  }
});

it("can be added to the Home Screen like the app's own page", () => {
  const tags = (html: string) =>
    [...html.matchAll(/<(?:link|meta)\b[^>]*>/g)]
      .map(([tag]) => tag.replace(/\s*\/?>$/, ">").replace(/\s+/g, " "))
      .filter((tag) => /manifest|apple-|web-app/.test(tag));
  const app = tags(readFileSync("src/renderer/browser/index.html", "utf8"));
  expect(app).toHaveLength(6);
  for (const { html, contentSecurityPolicy } of pages()) {
    expect(tags(html)).toEqual(app);
    for (const theme of ["light", "dark"] as const)
      expect(html).toContain(
        `<meta name="theme-color" media="(prefers-color-scheme: ${theme})" content="${signInPageColors[theme].background}">`,
      );
    expect(contentSecurityPolicy).toContain("manifest-src 'self';");
    expect(contentSecurityPolicy).toMatch(/img-src 'self'( data:)?;/);
  }
});

it("allows only the page's own script and styles, and Google's only for its button", () => {
  for (const { html, contentSecurityPolicy } of pages()) {
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
    expect(contentSecurityPolicy).toContain(
      `'sha256-${createHash("sha256").update(style).digest("base64")}'`,
    );
    expect(contentSecurityPolicy).toContain("default-src 'none'");
    // Style attributes, for the logo in Google's button, are the only inline exception.
    expect(contentSecurityPolicy.replace("style-src-attr 'unsafe-inline'", "")).not.toContain(
      "unsafe-",
    );
    expect(html).not.toMatch(/ style="| on[a-z]+="/);
  }
  const script =
    /<script type="module">([\s\S]*?)<\/script>/.exec(passkeySetupPage.html)?.[1] ?? "";
  const own = `script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'`;
  expect(withGoogle().contentSecurityPolicy).toContain(
    `${own} https://accounts.google.com/gsi/client;`,
  );
  // The setup page has the code, so nothing on it comes from or goes to another site.
  for (const { html, contentSecurityPolicy } of [signInPage(challenge), passkeySetupPage]) {
    expect(contentSecurityPolicy).toContain(`${own};`);
    expect(contentSecurityPolicy).toContain("connect-src 'self';");
    expect(contentSecurityPolicy + html).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
  }
  expect(withGoogle().html).toContain('data-client_id="client&quot;>&lt;script>"');
  expect(failurePage("rejected").contentSecurityPolicy).not.toContain("unsafe-");
  expect(failurePage("rejected").html).not.toContain("<script");
  expect(failurePage("rejected").contentSecurityPolicy).not.toContain("script-src");
});
