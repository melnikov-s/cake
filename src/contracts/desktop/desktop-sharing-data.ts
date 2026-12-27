import { Schema } from "effect";
import { exactHttpsOrigin } from "./network-access";

const GoogleRemoteAccessPreferences = Schema.Struct({
  clientId: Schema.String.check(
    Schema.isPattern(/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/),
    Schema.isMaxLength(256),
  ),
  allowedEmails: Schema.Array(
    Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/), Schema.isMaxLength(254)),
  ).check(Schema.isMaxLength(64)),
});
const octet = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])";
export const DesktopSharingPreferences = Schema.Struct({
  publicOrigin: Schema.optionalKey(exactHttpsOrigin),
  google: Schema.optionalKey(GoogleRemoteAccessPreferences),
  bind: Schema.String.check(
    Schema.isPattern(new RegExp(`^${octet}(\\.${octet}){3}$`)),
    Schema.makeFilter((value) => value !== "0.0.0.0", {
      message: "Use a concrete local IPv4 address, not a wildcard bind",
    }),
  ),
  port: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65535 })),
});
export interface DesktopSharingPreferences extends Schema.Schema.Type<
  typeof DesktopSharingPreferences
> {}
export const defaultDesktopSharingPreferences = (): DesktopSharingPreferences => ({
  bind: "127.0.0.1",
  port: 4317,
});
export const decodeDesktopSharingPreferences =
  Schema.decodeUnknownResult(DesktopSharingPreferences);
export const DesktopSharingInput = Schema.Struct({
  ...DesktopSharingPreferences.fields,
  enabled: Schema.Boolean,
});
export interface DesktopSharingInput extends Schema.Schema.Type<typeof DesktopSharingInput> {}
export const decodeDesktopSharingInput = Schema.decodeUnknownResult(DesktopSharingInput);
/** Sent only after the owner confirmed the change in Settings. Agent tools can't send it. */
const ownerConfirmed = Schema.optionalKey(Schema.Boolean);
export const DesktopSharingRequest = Schema.Struct({
  ...DesktopSharingInput.fields,
  ownerConfirmed,
});
export interface DesktopSharingRequest extends Schema.Schema.Type<typeof DesktopSharingRequest> {}
export const DesktopSharingUpdate = Schema.Struct({
  ...DesktopSharingPreferences.fields,
  ownerConfirmed,
});
export interface DesktopSharingUpdate extends Schema.Schema.Type<typeof DesktopSharingUpdate> {}
export const DesktopSharingState = Schema.Struct({
  preferences: DesktopSharingPreferences,
  status: Schema.Literals(["disabled", "starting", "serving", "stopping", "failed"]),
  bind: Schema.String,
  port: Schema.Number,
  url: Schema.optionalKey(Schema.String),
  publicOrigin: Schema.optionalKey(exactHttpsOrigin),
  editorPort: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  ),
  error: Schema.optionalKey(Schema.String),
  restorePending: Schema.optionalKey(Schema.Boolean),
});
export interface DesktopSharingState extends Schema.Schema.Type<typeof DesktopSharingState> {}
const RemoteSession = Schema.Struct({
  key: Schema.String,
  /** Who signed in: a Google account, or a passkey by its ID. A Cake that knows only accounts can't
   * read a list with passkeys, and then leaves sharing off. */
  email: Schema.optionalKey(Schema.String),
  passkeyId: Schema.optionalKey(Schema.String),
  expires: Schema.Number,
  /** Absent when the Cake before the restart didn't have them yet. */
  details: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      device: Schema.String,
      signedInAt: Schema.Number,
      lastActiveAt: Schema.Number,
    }),
  ),
});
export interface RemoteSession extends Schema.Schema.Type<typeof RemoteSession> {}
/** Lets the next Cake go on sharing after a restart, for the same browsers. */
export const DesktopSharingHandoff = Schema.Struct({
  port: Schema.Number,
  sessions: Schema.Array(RemoteSession),
  onlineId: Schema.optionalKey(Schema.String),
});
export interface DesktopSharingHandoff extends Schema.Schema.Type<typeof DesktopSharingHandoff> {}
export class DesktopSharingError extends Schema.TaggedError<DesktopSharingError>()(
  "DesktopSharingError",
  { message: Schema.String },
) {}
