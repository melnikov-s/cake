import type { StoreSnapshot } from "r-state-tree";
import { emptyAppearance, type CakeAppearance } from "../../contracts/application/appearance";
import { earlierAppearance, ownFromEarlier } from "../../contracts/application/earlier-appearance";
import type { RootStore } from "../stores/RootStore";

/** Gives a mounted window its appearance before it is painted. On a device that an earlier build
 * gave a separate look, `snapshot` still has it, and what differs from Cake stays the device's. */
export function startAppearance(
  root: RootStore,
  snapshot: StoreSnapshot | undefined,
  cake: CakeAppearance | undefined,
) {
  const { appearance } = root.settingsStore;
  if (cake) appearance.applyCakeAppearance(cake);
  const earlier = appearance.device === undefined ? undefined : earlierAppearance(snapshot);
  if (earlier)
    appearance.applyOwnAppearance(ownFromEarlier(earlier, cake?.appearance ?? emptyAppearance));
}
