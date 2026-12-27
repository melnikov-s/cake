import { Store } from "r-state-tree";
import type { Passkeys, PasskeySetup } from "../../contracts/desktop/passkeys";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";

/** The owner's passkeys. The Mac's own window adds, renames and removes them; the backend owns them. */
export class PasskeySettingsStore extends Store {
  state: Passkeys | undefined;
  pending = false;
  error: string | undefined;
  /** The open "Add a device" dialog. Only this window has its code. */
  adding:
    | {
        readonly setup?: PasskeySetup;
        /** Tells the passkey that the code added from the others. */
        readonly earlier: ReadonlySet<string>;
      }
    | undefined;
  /** The backend has announced the code, so its absence means that the code no longer works. */
  private announced = false;
  editing: { readonly id: string; readonly name: string } | undefined;
  private removingId: string | undefined;

  apply(state: Passkeys) {
    this.state = state;
    const expires = this.adding?.setup?.expires;
    if (expires !== undefined && state.setupExpires === expires) this.announced = true;
  }

  get list() {
    return this.state?.passkeys ?? [];
  }
  /** Those that can sign in at the saved address. */
  get working() {
    return this.list.filter(({ works }) => works);
  }
  get removing() {
    return this.list.find(({ id }) => id === this.removingId);
  }

  get added() {
    const { adding } = this;
    return adding && this.list.find(({ id }) => !adding.earlier.has(id));
  }
  get codeEnded() {
    const { adding } = this;
    return (
      adding?.setup !== undefined &&
      this.announced &&
      this.state?.setupExpires !== adding.setup.expires
    );
  }

  /** Shows a new code, which replaces an earlier one. */
  async add() {
    this.adding = { earlier: new Set(this.list.map(({ id }) => id)) };
    this.announced = false;
    await this.run(async () => {
      const setup = await ClientContext.consume(this)!.desktopSharing.startPasskeySetup();
      // Closed before the code arrived.
      if (!this.adding) return ClientContext.consume(this)!.desktopSharing.cancelPasskeySetup();
      this.adding = { ...this.adding, setup };
      if (this.state) this.apply(this.state);
    });
    if (!this.adding?.setup) this.adding = undefined;
  }
  async closeAdding() {
    const unused = this.adding?.setup && !this.added && !this.codeEnded;
    this.adding = undefined;
    if (unused) await this.cancelCode();
  }
  async cancelCode() {
    await this.run(() => ClientContext.consume(this)!.desktopSharing.cancelPasskeySetup());
  }

  edit(id: string) {
    const passkey = this.list.find((candidate) => candidate.id === id);
    this.error = undefined;
    this.editing = passkey && { id, name: passkey.name };
  }
  setName(name: string) {
    if (this.editing) this.editing = { ...this.editing, name };
  }
  cancelEditing() {
    if (!this.pending) this.editing = undefined;
  }
  async saveName() {
    const { editing } = this;
    if (!editing?.name.trim()) return;
    await this.run(() =>
      ClientContext.consume(this)!.desktopSharing.renamePasskey({
        id: editing.id,
        name: editing.name.trim(),
      }),
    );
    this.editing = undefined;
  }

  askToRemove(id: string) {
    this.error = undefined;
    this.removingId = id;
  }
  cancelRemoving() {
    if (!this.pending) this.removingId = undefined;
  }
  async remove() {
    const { removingId: id } = this;
    if (id === undefined) return;
    await this.run(() => ClientContext.consume(this)!.desktopSharing.removePasskey({ id }));
    this.removingId = undefined;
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
