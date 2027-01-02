import { Schema } from "effect";

/** An immutable browser build; the potentially large bundle/resources remain backend files. */
export const WidgetBrowserOutput = Schema.Struct({
  digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  /** The widget SDK that this was written for. Absent from before Cake recorded it. */
  sdk: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
});
export interface WidgetBrowserOutput extends Schema.Schema.Type<typeof WidgetBrowserOutput> {}
