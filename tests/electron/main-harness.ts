import type { ElectronApplication } from "@playwright/test";
import type { CakeEvent } from "../../src/contracts/application/cake-rpc-contract";

/** Isolate model HTTP to one configured loopback fixture; no inherited-provider fallback. */
export function installLocalModelHttpGuard(application: ElectronApplication, origin: string) {
  return application.evaluate((_electron, allowedOrigin) => {
    const original = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== allowedOrigin)
        throw new Error("External HTTP disabled in slash smoke fixture");
      return original(input, init);
    };
    return { allowedOrigin, installed: true as const };
  }, origin);
}

/** Sends a validated native event through Cake's smoke-only main-process event source. */
export function emitRendererEvent(application: ElectronApplication, event: CakeEvent) {
  return application.evaluate((_electron, input) => {
    const emit = (
      globalThis as typeof globalThis & {
        cakeSmokeEmitRendererEvent?: (event: CakeEvent) => void;
      }
    ).cakeSmokeEmitRendererEvent;
    if (!emit) throw new Error("Cake smoke event source is unavailable");
    emit(input);
  }, event);
}

/** Opens an artifact in the shown chat's pane, as its link in a message does. */
export function openArtifactLink(application: ElectronApplication, lineageId: string) {
  return emitRendererEvent(application, {
    type: "cake-link-open-requested",
    link: `cake://artifact/${lineageId}`,
  });
}
