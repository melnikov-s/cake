import { Store } from "r-state-tree";
import { sharedRunOf, type SharedRun } from "../../contracts/conversations/shared-run";

/**
 * Ends the current run. Reports its own problems and throws only the backend's refusal to end
 * other people's work.
 */
type EndRun = (confirmSharedRun?: string) => Promise<void> | void;

const refusalOf = (error: unknown) => (error instanceof Error ? sharedRunOf(error) : undefined);

/**
 * Asks before a stop ends other people's work. The backend decides whether to ask, because it
 * hears first when someone joins. This Store shows its question and repeats the command with
 * the answer, which is good only for the run and people that were shown.
 */
export class SharedRunPromptStore extends Store<{ stoppable?(): boolean }> {
  run: SharedRun | undefined;
  purpose: "stop" | "send" = "stop";
  /** Someone joined after the question was shown, so it is asked again. */
  changed = false;
  confirming = false;
  private end: EndRun | undefined;

  constructor(props: SharedRunPromptStore["props"]) {
    super(props);
    this.reaction(
      () => this.props.stoppable?.() ?? true,
      (stoppable) => {
        if (!stoppable) this.dismiss();
      },
    );
  }

  async attempt(purpose: "stop" | "send", end: EndRun) {
    try {
      await end();
    } catch (error) {
      const run = refusalOf(error);
      if (!run) throw error;
      if (this.signal.aborted) return;
      this.run = run;
      this.purpose = purpose;
      this.changed = false;
      this.end = end;
    }
  }

  async confirm() {
    const { run, end } = this;
    if (!run || !end || this.confirming) return;
    this.confirming = true;
    try {
      await end(run.confirmation);
      this.dismiss();
    } catch (error) {
      const next = refusalOf(error);
      if (!next) throw error;
      // Dismissed meanwhile, for example because the run ended.
      if (!this.run) return;
      this.run = next;
      this.changed = true;
    } finally {
      this.confirming = false;
    }
  }

  dismiss() {
    this.run = undefined;
    this.end = undefined;
    this.changed = false;
  }
}
