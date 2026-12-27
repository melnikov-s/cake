import { createHash } from "node:crypto";
import cakeIcon from "../../assets/cake-icon.svg?raw";
import passkeyScript from "./passkey-page.js?raw";

/** Pages a browser can see before sign-in. They load only the Home Screen manifest and
 * icon from Cake, and name no account or host. */
export interface SignInPage {
  readonly html: string;
  readonly contentSecurityPolicy: string;
}

/** Copies of the theme values in src/renderer/styles.css, which is not served before sign-in.
 * A test keeps them equal. */
export const signInPageColors = {
  light: {
    background: "oklch(0.98 0.003 250)",
    foreground: "oklch(0.205 0.012 252)",
    card: "oklch(0.998 0.001 250)",
    primary: "oklch(0.235 0.016 252)",
    "primary-foreground": "oklch(0.985 0.002 250)",
    "muted-foreground": "oklch(0.46 0.015 250)",
    border: "oklch(0.885 0.008 250)",
    ring: "oklch(0.58 0.18 252)",
  },
  dark: {
    background: "oklch(0.195 0.005 260)",
    foreground: "oklch(0.94 0.004 255)",
    card: "oklch(0.238 0.007 260)",
    primary: "oklch(0.94 0.004 255)",
    "primary-foreground": "oklch(0.165 0.006 260)",
    "muted-foreground": "oklch(0.715 0.01 255)",
    border: "oklch(0.32 0.008 258)",
    ring: "oklch(0.68 0.17 250)",
  },
} as const;

const variables = (colors: Readonly<Record<string, string>>) =>
  Object.entries(colors)
    .map(([name, value]) => `--${name}:${value}`)
    .join(";");

// Google's button frame is light only. Without its own color scheme, a dark page would give the
// frame an opaque white backdrop.
const styles = `
:root{color-scheme:light;${variables(signInPageColors.light)}}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;${variables(signInPageColors.dark)}}}
*{box-sizing:border-box;margin:0}
body{min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px 16px;background:var(--background);color:var(--foreground);font:0.875rem/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",sans-serif;-webkit-text-size-adjust:100%}
main{width:100%;max-width:352px;display:grid;justify-items:center;padding:32px 24px;text-align:center;background:var(--card);border:1px solid var(--border);border-radius:12px;box-shadow:0 1px 3px rgb(0 0 0/0.07),0 1px 2px rgb(0 0 0/0.04)}
main>svg{width:40px;height:40px;margin-bottom:12px}
h1{font-size:1.125rem;line-height:1.35;font-weight:600;letter-spacing:-0.01em;text-wrap:balance}
p{margin-top:6px;color:var(--muted-foreground);text-wrap:pretty}
.or{margin-top:16px}
.google{margin-top:16px;min-height:44px;color-scheme:light}
.action{display:inline-flex;align-items:center;justify-content:center;height:36px;margin-top:24px;padding:0 16px;border-radius:8px;background:var(--primary);color:var(--primary-foreground);font-weight:500;text-decoration:none}
.action:hover{opacity:0.9}
.action:active{transform:scale(0.99)}
button.action{border:0;font-family:inherit;font-size:inherit;line-height:inherit}
.action:disabled{opacity:0.5;transform:none}
[role=status]:empty{display:none}
.action:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
@media (pointer:coarse){.action{height:44px;padding:0 24px}}
`;
const digest = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
const styleHash = digest(styles);

const escapeAttribute = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

// Added from here, Cake opens like it does from its own page: keep these like browser/index.html.
// The status bar takes these pages' background. A test compares them.
const homeScreen = `<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Cake"><meta name="apple-mobile-web-app-status-bar-style" content="default"><meta name="theme-color" media="(prefers-color-scheme: light)" content="${signInPageColors.light.background}"><meta name="theme-color" media="(prefers-color-scheme: dark)" content="${signInPageColors.dark.background}">`;

const page = (title: string, content: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${homeScreen}<title>${title}</title><style>${styles}</style></head><body><main>${cakeIcon.trim()}<h1>${title}</h1>${content}</main></body></html>`;

const scriptHash = digest(passkeyScript);

const passkeyAction = (label: string, attributes: string) =>
  `<noscript><p>Turn on JavaScript to continue.</p></noscript><div data-passkey=${attributes}><button class="action" type="button" disabled>${label}</button><p role="status"></p></div>`;
const passkeyScriptTag = `<script type="module">${passkeyScript}</script>`;

export interface GoogleButton {
  readonly clientId: string;
  readonly origin: string;
  /** Binds Google's ID token to this browser. */
  readonly nonce: string;
  /** Lets Google's script add the styles for its own button. It allows no script. */
  readonly styleNonce: string;
}
const googleSection = ({ clientId, origin, nonce, styleNonce }: GoogleButton) =>
  `<p class="or">or</p><script src="https://accounts.google.com/gsi/client" nonce="${styleNonce}" async></script><div id="g_id_onload" data-client_id="${escapeAttribute(clientId)}" data-login_uri="${escapeAttribute(origin)}/auth/google/callback" data-ux_mode="redirect" data-nonce="${nonce}" data-auto_prompt="false"></div><div class="google"><div class="g_id_signin" data-type="standard" data-theme="outline" data-size="large" data-width="240"></div></div>`;

/** Says the same whether or not there are passkeys, so it offers them even if there are none. */
export function signInPage(options: {
  readonly publicKey: object;
  readonly returnTo: string;
  readonly google?: GoogleButton;
}): SignInPage {
  const { publicKey, returnTo, google } = options;
  // Google draws its logo from a data: image clipped by a style attribute. Neither can run script.
  const contentSecurityPolicy = google
    ? `default-src 'none'; script-src ${scriptHash} https://accounts.google.com/gsi/client; frame-src https://accounts.google.com; connect-src 'self' https://accounts.google.com/gsi/; style-src ${styleHash} 'nonce-${google.styleNonce}' https://accounts.google.com/gsi/style; style-src-attr 'unsafe-inline'; img-src 'self' data:; manifest-src 'self'; base-uri 'none'; form-action https://accounts.google.com 'self'; frame-ancestors 'none'`
    : passkeyPolicy;
  return {
    contentSecurityPolicy,
    html: page(
      "Sign in to Cake",
      `${passkeyAction(
        "Sign in with a passkey",
        `"get" data-options="${escapeAttribute(JSON.stringify(publicKey))}" data-return="${escapeAttribute(returnTo)}"`,
      )}${google ? googleSection(google) : ""}${passkeyScriptTag}`,
    ),
  };
}

/** Loads nothing from another site, so none can read the setup code. */
const passkeyPolicy = `default-src 'none'; script-src ${scriptHash}; connect-src 'self'; style-src ${styleHash}; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

/** The same for every visitor. Only the script sees whether there is a code. */
export const passkeySetupPage: SignInPage = {
  contentSecurityPolicy: passkeyPolicy,
  html: page(
    "Add this device to Cake",
    `<p>A passkey lets this device control the Mac.</p>${passkeyAction("Create passkey", `"create" data-return="/"`)}${passkeyScriptTag}`,
  ),
};

const failures = {
  account: {
    title: "This account can’t open Cake",
    detail: "Try another Google account, or ask the owner to approve this one.",
  },
  expired: {
    title: "This sign-in has expired",
    detail: "It was already used, or it took too long.",
  },
  stopped: {
    title: "New sign-ins are stopped",
    detail: "The owner can allow them again at the Mac.",
  },
  rejected: {
    title: "Cake couldn’t verify this sign-in",
    detail: "You are not signed in. Start again from the sign-in page.",
  },
} as const;
export type SignInFailure = keyof typeof failures;

export function failurePage(failure: SignInFailure): SignInPage {
  const { title, detail } = failures[failure];
  return {
    contentSecurityPolicy: `default-src 'none'; style-src ${styleHash}; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    html: page(title, `<p>${detail}</p><a class="action" href="/auth/login">Try again</a>`),
  };
}
