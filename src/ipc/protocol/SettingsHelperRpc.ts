import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  BackendSetting,
  BackendSettingWrite,
  SettingsHelperAnswer,
  SettingsHelperAsk,
  SettingsHelperCallResult,
  SettingsHelperError,
} from "../../contracts/application/settings-helper";

export const SettingsHelperRpc = RpcGroup.make(
  Rpc.make("settingsHelper.settings", {
    success: Schema.Array(BackendSetting),
    error: SettingsHelperError,
  }),
  Rpc.make("settingsHelper.change", {
    payload: { writes: Schema.Array(BackendSettingWrite).check(Schema.isMaxLength(50)) },
    success: Schema.Array(Schema.Struct({ before: BackendSetting, after: BackendSetting })),
    error: SettingsHelperError,
  }),
  /** Interrupting it stops the model and what it still wanted to do. */
  Rpc.make("settingsHelper.ask", {
    payload: SettingsHelperAsk,
    success: SettingsHelperAnswer,
    error: SettingsHelperError,
  }),
  Rpc.make("settingsHelper.respond", {
    payload: { callId: Schema.String, result: SettingsHelperCallResult },
    success: Schema.Void,
    error: SettingsHelperError,
  }),
);
