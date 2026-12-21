import { Layer } from "effect";
import { makeSessionBindingStorageLive } from "../../../src/services/storage/SessionBindingStorage";
import { makeSessionCardStorageLive } from "../../../src/services/storage/SessionCardStorage";

/** Everything Cake itself saves for sessions whose transcript an integration owns. */
export const makeIntegrationStorageLive = (stateDirectory: string) =>
  Layer.merge(
    makeSessionBindingStorageLive(stateDirectory),
    makeSessionCardStorageLive(stateDirectory),
  );
