import { Store } from "r-state-tree";
import type {
  EphemeralInstruction,
  EphemeralInstructionChange,
} from "../../contracts/cake-chats/ephemeral-instructions";

export interface EphemeralInstructionCapabilities {
  items(): readonly EphemeralInstruction[];
  change(change: EphemeralInstructionChange): Promise<void>;
}

const counted = (count: number, noun: string) =>
  count ? [`${count} ${noun}${count === 1 ? "" : "s"}`] : [];

/** The skills and temporary instructions that are active in one chat. */
export class EphemeralInstructionStore extends Store<{
  capabilities?: EphemeralInstructionCapabilities;
}> {
  error: string | undefined;

  get items(): readonly EphemeralInstruction[] {
    return this.props.capabilities?.items() ?? [];
  }

  /** Such as "3 skills active". */
  get summary() {
    const skills = this.items.filter(({ kind }) => kind === "skill").length;
    const names = [
      ...counted(skills, "skill"),
      ...counted(this.items.length - skills, "instruction"),
    ];
    return `${names.join(", ")} active`;
  }

  setEnd(id: string, endsAt: number | undefined) {
    return this.change({ _tag: "SetEnd", id, ...(endsAt === undefined ? null : { endsAt }) });
  }

  close(id: string) {
    return this.change({ _tag: "Close", id });
  }

  private async change(change: EphemeralInstructionChange) {
    this.error = undefined;
    try {
      await this.props.capabilities?.change(change);
    } catch (error) {
      if (!this.signal.aborted) this.error = error instanceof Error ? error.message : String(error);
    }
  }
}
