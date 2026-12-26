import { Schema } from "effect";
import { DiskWriteReading } from "./disk-writes";
import { CpuReading, MemoryReading } from "./process-use";

export const ResourceName = Schema.Literals(["memory", "cpu", "diskWrites"]);
export type ResourceName = typeof ResourceName.Type;

/** One recorded violation. Its evidence is read separately, by ID. */
export const ResourceIncidentSummary = Schema.Struct({
  id: Schema.String,
  at: Schema.String,
  resource: ResourceName,
  title: Schema.String,
  message: Schema.String,
});
export interface ResourceIncidentSummary extends Schema.Schema.Type<
  typeof ResourceIncidentSummary
> {}

export const ResourceIncidentReport = Schema.Struct({
  ...ResourceIncidentSummary.fields,
  /** What to ask an agent, with the recorded evidence. Never sent by Cake itself. */
  prompt: Schema.String,
});
export interface ResourceIncidentReport extends Schema.Schema.Type<typeof ResourceIncidentReport> {}

export class ResourceIncidentError extends Schema.TaggedError<ResourceIncidentError>()(
  "ResourceIncidentError",
  { message: Schema.String },
) {}

/** One entry per resource that Cake measures about itself. */
export const ResourceUse = Schema.Struct({
  /** Null where the operating system cannot say. */
  memory: Schema.NullOr(MemoryReading),
  cpu: Schema.NullOr(CpuReading),
  diskWrites: DiskWriteReading,
  /** Newest first. */
  incidents: Schema.Array(ResourceIncidentSummary),
});
export interface ResourceUse extends Schema.Schema.Type<typeof ResourceUse> {}

/** One wording for the Settings page, its search and the `cake` tool. */
export const resourceAlertsText = {
  label: "Alert me when Cake uses too much",
  description: "Memory, CPU or disk writes. Shown in Cake and as a system notification.",
  limits: "One alert per problem. Problems are recorded below even when alerts are off.",
};
