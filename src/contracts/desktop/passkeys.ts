import { Schema } from "effect";

export const PasskeyName = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
  Schema.isPattern(/^\P{Cc}*$/u),
);

/** What the owner and agents may see. `id` is Cake's own, not the credential's. */
const Passkey = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** The only web address it works at. */
  origin: Schema.String,
  addedAt: Schema.Number,
  lastUsedAt: Schema.optionalKey(Schema.Number),
  /** Whether that is Cake's address now. */
  works: Schema.Boolean,
});

export const Passkeys = Schema.Struct({
  passkeys: Schema.Array(Passkey),
  /** The saved passkeys can't be read, so none of them works. */
  unreadable: Schema.Boolean,
  /** When the setup code that waits for a device expires. Never the code itself. */
  setupExpires: Schema.optionalKey(Schema.Number),
});
export interface Passkeys extends Schema.Schema.Type<typeof Passkeys> {}

export const PasskeyRename = Schema.Struct({ id: Schema.String, name: PasskeyName });
export const PasskeyRemoval = Schema.Struct({ id: Schema.String });

/** Only for the owner's own window. The URL holds the setup code. */
export const PasskeySetup = Schema.Struct({ url: Schema.String, expires: Schema.Number });
export interface PasskeySetup extends Schema.Schema.Type<typeof PasskeySetup> {}

export class PasskeyError extends Schema.TaggedError<PasskeyError>()("PasskeyError", {
  message: Schema.String,
}) {}
