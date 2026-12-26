import { Context, type Effect, type Scope } from "effect";

export class SleepBlocker extends Context.Service<
  SleepBlocker,
  {
    /**
     * Until the scope closes, the computer does not sleep for lack of user activity. The display
     * may turn off, and closing a laptop's lid or choosing Sleep still works.
     */
    readonly hold: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("cake/services/electron/SleepBlocker") {}
