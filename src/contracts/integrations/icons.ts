import { Schema } from "effect";
import { ProjectIcon } from "../application/application-data";

/** Icons Cake draws itself, in the order Settings offers them. */
export const integrationIconNames = [
  "lake",
  "river",
  "waves",
  "water",
  "cloud",
  "spark",
  "robot",
  "terminal",
  "bolt",
  "leaf",
  "flask",
  "globe",
] as const;
export const IntegrationIconName = Schema.Literals(integrationIconNames);
export type IntegrationIconName = typeof IntegrationIconName.Type;

/** Never markup or a URL, because integrations supply these too. */
export const IntegrationIcon = Schema.Union([IntegrationIconName, ProjectIcon]);
export type IntegrationIcon = typeof IntegrationIcon.Type;

/** All it takes to show which integration something runs on. */
export const IntegrationIdentity = Schema.Struct({
  name: Schema.String,
  icon: Schema.optionalKey(IntegrationIcon),
});
export interface IntegrationIdentity extends Schema.Schema.Type<typeof IntegrationIdentity> {}

const IconFile = Schema.Struct({ path: Schema.NonEmptyString });
const id = Schema.NonEmptyString;

/** `null` returns to the integration's own icon. A path is read by the backend. */
export const SetIntegrationIcon = Schema.Struct({
  id,
  icon: Schema.NullOr(Schema.Union([IntegrationIcon, IconFile])),
});
export interface SetIntegrationIcon extends Schema.Schema.Type<typeof SetIntegrationIcon> {}

/** Agents pass a name or a path, never image bytes. */
export const AgentSetIntegrationIcon = Schema.Struct({
  id,
  icon: Schema.NullOr(Schema.Union([IntegrationIconName, IconFile])),
});
