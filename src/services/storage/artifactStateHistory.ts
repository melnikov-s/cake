import type { ArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import {
  carryStateEdits,
  type ArtifactState,
  type ArtifactStateEdit,
  type ArtifactStateSince,
} from "../../contracts/artifacts/artifact-state";
import { applyStateEdit, statePointerKeys } from "../../contracts/artifacts/artifact-state-edit";

type StateValue = ArtifactState["value"];
type Edits = readonly ArtifactStateEdit[];

/** One save: what led from `version` to the next one. */
interface Save {
  readonly version: number;
  /** JSON of the value at `version`. Without it, the edits of the saves before lead there. */
  readonly before?: string;
  /** Missing if the save replaced the whole value. */
  readonly edits?: Edits;
  readonly writer?: string;
  readonly characters: number;
}

const maximumCharacters = 32 * 1_048_576;
/** So that an old version never takes long to restore. */
const maximumRun = 200;

const parse = (json: string): StateValue => JSON.parse(json);
const apply = (value: StateValue, edits: Edits) =>
  edits.reduce((root, edit) => applyStateEdit(root, edit, statePointerKeys(edit.path)), value);

/**
 * The last versions of widget states, only in memory. They show what somebody changed since the
 * version that an edit was written for. Where they end, for example after a restart, such an edit
 * is refused like any other save of an old version.
 */
export class ArtifactStateHistory {
  /** The widget that was saved longest ago comes first. */
  private readonly saves = new Map<ArtifactLineageId, Save[]>();
  private characters = 0;

  constructor(private readonly limit = maximumCharacters) {}

  /** Call it once the version after `previous` is on disk. */
  remember(previous: ArtifactState, save: Pick<Save, "edits" | "writer"> = {}) {
    const { lineageId, version } = previous;
    const last = this.saves.get(lineageId)?.at(-1);
    if (last && last.version !== version - 1) this.forget(lineageId);
    const saves = this.saves.get(lineageId) ?? [];
    const start = saves.findLastIndex((item) => item.before !== undefined);
    const run = saves.slice(Math.max(start, 0));
    const edited = run.reduce((sum, item) => sum + item.characters, 0);
    const continues =
      run.length > 0 &&
      run.length < maximumRun &&
      run.every((item) => item.edits) &&
      // The start of the run counts once in `edited`.
      edited < 2 * run[0]!.before!.length;
    const before = continues ? undefined : JSON.stringify(previous.value);
    const characters = (before?.length ?? 0) + (save.edits ? JSON.stringify(save.edits).length : 0);
    saves.push({ version, ...save, ...(before === undefined ? null : { before }), characters });
    this.saves.delete(lineageId);
    this.saves.set(lineageId, saves);
    this.characters += characters;
    this.shrink();
  }

  keepOnly(lineageIds: ReadonlySet<ArtifactLineageId>) {
    for (const lineageId of this.saves.keys())
      if (!lineageIds.has(lineageId)) this.forget(lineageId);
  }

  /** The state as edits, if the reader's version is known and they are shorter than the state. */
  since(state: ArtifactState, known: number | undefined): ArtifactStateSince {
    // Version 0 stands for whatever a copy shows before the first save.
    if (!known || known > state.version) return state;
    const saves = this.upTo(state);
    const at = saves.findIndex((save) => save.version === known);
    const later = at < 0 ? [] : saves.slice(at);
    if (at < 0 && !(known === state.version && saves.length)) return state;
    const edits: ArtifactStateEdit[] = [];
    for (const save of later) {
      if (!save.edits) return state;
      edits.push(...save.edits);
    }
    const whole = saves.findLast((save) => save.before !== undefined)!.before!.length;
    if (edits.length && JSON.stringify(edits).length > whole) return state;
    return { lineageId: state.lineageId, version: state.version, since: known, edits };
  }

  /**
   * What a writer had in front of them when they wrote edits for `version`: that version with the
   * writer's own later updates. Undefined if it is not known any more.
   */
  base(
    current: ArtifactState,
    version: number,
    writer: string | undefined,
    initial: StateValue = null,
  ): StateValue | undefined {
    const saves = this.upTo(current);
    const at = saves.findIndex((save) => save.version === version);
    const later = at < 0 ? [] : saves.slice(at);
    const own = (save: Save) => writer !== undefined && save.writer === writer;
    const foreign = later.findIndex((save) => !own(save));
    if (later.length && foreign < 0) return current.value;
    // Before the first save, copies show their own initial value, not each other's.
    if (foreign <= 0 && version === 0 && !later.some(own)) return initial;
    if (foreign < 0) return undefined;
    const rest = later.slice(foreign);
    let theirs = this.valueAt(saves, at + foreign);
    if (!rest.some(own)) return theirs;
    let mine = foreign === 0 && version === 0 ? initial : this.valueAt(saves, at + foreign);
    for (const [index, save] of rest.entries()) {
      if (own(save) && save.edits) {
        const carried = carryStateEdits({ mine: theirs, theirs: mine }, save.edits);
        if ("clash" in carried) return undefined;
        ({ mine: theirs, theirs: mine } = carried);
      } else if (save.edits) theirs = apply(theirs, save.edits);
      else if (rest.slice(index + 1).some(own))
        theirs = this.valueAt(saves, at + foreign + index + 1);
    }
    return mine;
  }

  /** The saves that led to this state, without those after it. */
  private upTo(state: ArtifactState): readonly Save[] {
    const saves = this.saves.get(state.lineageId) ?? [];
    const end = saves.findIndex((save) => save.version === state.version - 1);
    return saves.slice(0, end + 1);
  }

  private valueAt(saves: readonly Save[], index: number): StateValue {
    const start = saves.findLastIndex((save, at) => at <= index && save.before !== undefined);
    return saves
      .slice(start, index)
      .reduce((value, save) => apply(value, save.edits!), parse(saves[start]!.before!));
  }

  private forget(lineageId: ArtifactLineageId) {
    for (const save of this.saves.get(lineageId) ?? []) this.characters -= save.characters;
    this.saves.delete(lineageId);
  }

  private shrink() {
    for (const [lineageId, saves] of this.saves) {
      while (this.characters > this.limit) {
        const next = saves.findIndex((save, at) => at > 0 && save.before !== undefined);
        if (next < 0) break;
        for (const save of saves.splice(0, next)) this.characters -= save.characters;
      }
      if (this.characters <= this.limit) return;
      // Only the last save of the widget that was saved just now is worth more than the limit.
      if (lineageId === [...this.saves.keys()].at(-1)) return;
      this.forget(lineageId);
    }
  }
}
