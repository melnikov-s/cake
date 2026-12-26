import { Store } from "r-state-tree";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";

/** Signs the person out of Cake in this browser, together with the messages it still keeps. */
export class SignOutStore extends Store<{ onSignedOut(): void }> {
  /** Set while the person decides about messages that would be deleted. */
  unsent = 0;
  pending = false;
  error: string | undefined;

  private get outbox() {
    return ClientContext.consume(this)?.outbox;
  }

  async request() {
    this.error = undefined;
    this.unsent = this.outbox?.waiting ?? 0;
    if (!this.unsent) await this.confirm();
  }

  cancel() {
    this.unsent = 0;
  }

  async confirm() {
    if (this.pending) return;
    this.pending = true;
    try {
      const response = await fetch("/auth/logout", { method: "POST", redirect: "manual" });
      if (response.type !== "opaqueredirect") throw new Error("Cake did not sign you out.");
      // The next page deletes files that could not be deleted here.
      await this.outbox?.clear().catch(() => undefined);
      this.props.onSignedOut();
      window.location.assign("/auth/login");
    } catch (error) {
      // The messages stay, because this browser is still signed in.
      this.error =
        error instanceof TypeError
          ? "Can't reach Cake, so you are still signed in."
          : describeError(error).message;
    } finally {
      this.pending = false;
      this.unsent = 0;
    }
  }
}
