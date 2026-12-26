import { Schema } from "effect";
import { DiskWriteReading } from "./disk-writes";

/** One entry per resource that Cake measures about itself. */
export const ResourceUse = Schema.Struct({
  diskWrites: DiskWriteReading,
});
export interface ResourceUse extends Schema.Schema.Type<typeof ResourceUse> {}
