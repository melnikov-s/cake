import type { Browser } from "@playwright/test";
import { iPhone } from "./signed-in-sharing";

/** A device with its own cookies, and an authenticator like an iPhone's. */
export const makePasskeyDevice = async (
  browser: Browser,
  options: Parameters<Browser["newContext"]>[0] = { userAgent: iPhone },
) => {
  const context = await browser.newContext({ ...options, ignoreHTTPSErrors: true });
  context.setDefaultTimeout(10_000);
  const tab = await context.newPage();
  const problems: string[] = [];
  tab.on("console", (message) => {
    if (/content security policy/i.test(message.text())) problems.push(message.text());
  });
  tab.on("pageerror", (error) => problems.push(error.message));
  const devtools = await context.newCDPSession(tab);
  await devtools.send("WebAuthn.enable");
  const { authenticatorId } = await devtools.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      defaultBackupEligibility: true,
      defaultBackupState: true,
    },
  });
  return {
    context,
    tab,
    problems,
    status: tab.getByRole("status"),
    button: tab.getByRole("button"),
    passkeys: async () =>
      (await devtools.send("WebAuthn.getCredentials", { authenticatorId })).credentials,
    recognizesOwner: (isUserVerified: boolean) =>
      devtools.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified }),
  };
};
