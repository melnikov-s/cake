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

const describe = (risk: SignInRisk, enabling: boolean) => {
  switch (risk.kind) {
    case "no-sign-in":
      return {
        title: enabling ? "Share without sign-in?" : "Turn off sign-in?",
        text: `Anyone on your network who reaches ${risk.origin ?? "Cake"} can run commands and read files on this computer. Cake refuses visitors from the internet.`,
        action: enabling ? "Share without sign-in" : "Turn off sign-in",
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
  const { risk } = confirming;
  const { title, text, action } = describe(risk, confirming.action === "enable");
  return (
    <DialogBackdrop onClose={() => sharing.cancelConfirmation()}>
      <DialogContent
        role="alertdialog"
        aria-labelledby="sharing-confirmation-title"
        aria-describedby="sharing-confirmation-text"
      >
        <DialogHeader>
          <DialogTitle id="sharing-confirmation-title">{title}</DialogTitle>
          <DialogDescription id="sharing-confirmation-text" className="break-words">
            {text}
          </DialogDescription>
          {risk.kind === "accounts" && (
            <ul className="grid gap-1 pt-1 text-xs font-medium break-all">
              {risk.emails.map((email) => (
                <li key={email}>{email}</li>
              ))}
            </ul>
          )}
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" autoFocus onClick={() => sharing.cancelConfirmation()}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={() => void sharing.confirm()}>
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
});
