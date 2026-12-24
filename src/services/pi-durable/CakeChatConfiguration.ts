import { Context } from "effect";

export interface CakeChatLocation {
  readonly workingDirectory: string;
  readonly sessionDirectory: string;
}

/** Process configuration; project identities and locations are resolved by domain policy. */
export interface CakeChatRuntimeConfiguration {
  readonly location: CakeChatLocation;
  readonly agentDirectory: string;
  /**
   * Permanent chats run on ordinary sessions of any integration instead of Pi Durable. Off until
   * the cutover, which deletes this. Not a user setting.
   */
  readonly onSessions?: boolean;
}

export class CakeChatConfiguration extends Context.Service<
  CakeChatConfiguration,
  CakeChatRuntimeConfiguration
>()("cake/services/pi-durable/CakeChatConfiguration") {}
