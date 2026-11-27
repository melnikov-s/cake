import { Context, type Effect } from "effect";

export interface RelaunchConfirmation {
  readonly message: string;
  readonly detail: string;
}

/**
 * Host capability to quit and start Cake again. Only the desktop host provides it; a headless
 * server's operator restarts it. With a confirmation, the user may decline; the result says
 * whether Cake is relaunching.
 */
export class ApplicationRelaunch extends Context.Service<
  ApplicationRelaunch,
  { readonly relaunch: (confirmation?: RelaunchConfirmation) => Effect.Effect<boolean> }
>()("cake/services/startup/ApplicationRelaunch") {}
