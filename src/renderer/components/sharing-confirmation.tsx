import { observer } from "r-state-tree/react";
import type { SignInRisk } from "../../contracts/desktop/sign-in-protection";
import type { DesktopSharingSettingsStore } from "../stores/DesktopSharingSettingsStore";
import { Button } from "./ui/button";
import {
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

const describe = (risk: SignInRisk, sharing: DesktopSharingSettingsStore) => {
  const devices = sharing.passkeys.working.map(({ name }) => name).join(", ");
  switch (risk.kind) {
    case "no-sign-in":
      return {
        title: "Share without sign-in?",
        text: `Without the internet address, nobody has to sign in: anyone on your network who reaches Cake can run commands and read files on this computer.${devices ? ` These passkeys stop working: ${devices}.` : ""}`,
        action: "Share without sign-in",
      };
    case "address":
      return {
        title: "Change the internet address?",
        text: [
          "Passkeys work only at the address they were made for.",
          risk.stop.length > 0 &&
            `These stop working: ${risk.stop.join(", ")}. Add the devices again afterwards.`,
          risk.resume.length > 0 &&
            `These work again and can control this computer: ${risk.resume.join(", ")}.`,
        ]
          .filter(Boolean)
          .join(" "),
        action: "Change address",
      };
    case "google-off":
      return {
        title: "Turn off Google sign-in?",
        text: risk.passkeys.length
          ? `Google accounts can no longer sign in. Only these passkeys can: ${risk.passkeys.join(", ")}.`
          : "You have no passkey for this address, so nobody can sign in until you add a device.",
        action: "Turn off Google",
      };
    case "accounts":
      return {
        title: "Give these accounts full access?",
        text: "Each can run commands and read files on this computer, from anywhere.",
        action: "Give full access",
      };
    case "client":
      return {
        title: "Change the Google client?",
        text: "Use only a client that you created. Whoever controls it can get into this computer.",
        action: "Change client",
      };
  }
};

export const SharingConfirmation = observer(function SharingConfirmation({
  sharing,
}: {
  sharing: DesktopSharingSettingsStore;
}) {
  const confirming = sharing.confirming;
  if (!confirming) return null;
  const questions = confirming.risks.map((risk) => ({ risk, ...describe(risk, sharing) }));
  const [first] = questions;
  if (!first) return null;
  const several = questions.length > 1;
  return (
    <DialogBackdrop onClose={() => sharing.cancelConfirmation()}>
      <DialogContent
        role="alertdialog"
        aria-labelledby="sharing-confirmation-title"
        aria-describedby="sharing-confirmation-text"
      >
        <DialogHeader>
          <DialogTitle id="sharing-confirmation-title">
            {several ? "Change who can sign in?" : first.title}
          </DialogTitle>
          <div id="sharing-confirmation-text" className="grid gap-3">
            {questions.map(({ risk, title, text }) => (
              <div key={risk.kind} className="grid gap-1">
                {several && <strong className="text-xs font-medium">{title}</strong>}
                <DialogDescription className="break-words">{text}</DialogDescription>
                {risk.kind === "accounts" && (
                  <ul className="grid gap-1 pt-1 text-xs font-medium break-all">
                    {risk.emails.map((email) => (
                      <li key={email}>{email}</li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" autoFocus onClick={() => sharing.cancelConfirmation()}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={() => void sharing.confirm()}>
            {several ? "Change all" : first.action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
});
