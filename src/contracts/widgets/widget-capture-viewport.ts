import { Schema } from "effect";

const side = (minimum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum: 2_000 }));

/** The size of the view that a picture shows, in CSS pixels. */
export const WidgetCaptureViewport = Schema.Struct({ width: side(320), height: side(240) });
export interface WidgetCaptureViewport extends Schema.Schema.Type<typeof WidgetCaptureViewport> {}
