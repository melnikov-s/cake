import { Store } from "r-state-tree";
import type { SignedInBrowsers } from "../../contracts/desktop/signed-in-browsers";
import { ClientError } from "../client/Client";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";

/** Who is signed in through browser sharing, and ending that. The backend owns all of it. */
export class SignedInBrowsersStore extends Store {
  /** `null` when this window may not see them. */
  state: SignedInBrowsers | null | undefined;
  historyOpen = false;
  pending = false;
  error: string | undefined;
  /** What the open question is about. */
  private asked: { readonly browserId?: string } | undefined;
  stopNewSignIns = false;

  apply(state: SignedInBrowsers | null) {
    this.state = state;
  }

  toggleHistory() {
    this.historyOpen = !this.historyOpen;
  }

  /** The browsers that the open question would sign out. Empty when nothing is asked. */
  get leaving() {
    const { asked } = this;
    if (!asked) return [];
    return (this.state?.browsers ?? []).filter(
      ({ id }) => asked.browserId === undefined || id === asked.browserId,
    );
  }

  get leavingAll() {
    return this.asked !== undefined && this.asked.browserId === undefined;
  }

  ask(browserId?: string) {
    this.error = undefined;
    this.stopNewSignIns = false;
    this.asked = browserId === undefined ? {} : { browserId };
  }

  setStopNewSignIns(value: boolean) {
    this.stopNewSignIns = value;
  }

  cancel() {
    if (!this.pending) this.asked = undefined;
  }

  async signOut() {
    const { asked, stopNewSignIns } = this;
    if (!asked) return;
    const leavesToo = this.leaving.some(({ current }) => current);
    await this.run(async () => {
      try {
        await ClientContext.consume(this)!.signedInBrowsers.signOut({ ...asked, stopNewSignIns });
      } catch (error) {
        // Signing this browser out closes the connection that the answer would come over.
        if (!(leavesToo && error instanceof ClientError && error.kind === "transport")) throw error;
      }
    });
    // The new list can hide this question before the answer, so another one may be open by now.
    if (this.asked === asked) this.asked = undefined;
  }

  async allowNewSignIns() {
    await this.run(() => ClientContext.consume(this)!.desktopSharing.allowNewSignIns());
  }

  private async run(operation: () => Promise<void>) {
    if (this.pending) return;
    this.pending = true;
    this.error = undefined;
    try {
      await operation();
    } catch (error) {
      this.error = describeError(error).message;
    } finally {
      this.pending = false;
    }
  }
}
