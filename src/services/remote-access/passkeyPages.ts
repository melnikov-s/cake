import { createHash } from "node:crypto";
import script from "./passkey-page.js?raw";
import { escapeAttribute, page, styleHash, type SignInPage } from "./signInPages";

const scriptHash = `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
/** Loads nothing from another site, so none can read the setup code. */
const contentSecurityPolicy = `default-src 'none'; script-src ${scriptHash}; connect-src 'self'; style-src ${styleHash}; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

const passkeyPage = (
  title: string,
  content: string,
  action: { readonly label: string; readonly attributes: string },
): SignInPage => ({
  contentSecurityPolicy,
  html: page(
    title,
    `${content}<noscript><p>Turn on JavaScript to continue.</p></noscript><div data-passkey=${action.attributes}><button class="action" type="button" disabled>${action.label}</button><p role="status"></p></div><script type="module">${script}</script>`,
  ),
});

/** Says the same whether or not there are passkeys. */
export const passkeySignInPage = (options: {
  readonly publicKey: object;
  readonly returnTo: string;
}) =>
  passkeyPage("Sign in to Cake", "", {
    label: "Sign in with a passkey",
    attributes: `"get" data-options="${escapeAttribute(JSON.stringify(options.publicKey))}" data-return="${escapeAttribute(options.returnTo)}"`,
  });

/** The same for every visitor. Only the script sees whether there is a code. */
export const passkeySetupPage = passkeyPage(
  "Add this device to Cake",
  "<p>A passkey lets this device control the Mac.</p>",
  { label: "Create passkey", attributes: `"create" data-return="/"` },
);
