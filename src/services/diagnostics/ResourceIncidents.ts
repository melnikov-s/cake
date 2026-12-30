import { Context, Effect, FileSystem, Layer, Path, Schema, Semaphore, Struct } from "effect";
import {
  ResourceIncidentSummary,
  type ResourceIncidentSummary as Summary,
} from "../../contracts/application/resource-use";
import { atomicWriteFile } from "../storage/internal/atomicFile";

const MAX_INCIDENTS = 20;
/** Far above what the bounded evidence needs; a record can never grow past it. */
const MAX_EVIDENCE_CHARACTERS = 48_000;

/**
 * A violation and what was found out about it, by kind of evidence. Holds IDs, counts, sizes and
 * code locations; never chat text, file contents or secrets.
 */
export const ResourceIncident = Schema.Struct({
  ...ResourceIncidentSummary.fields,
  evidence: Schema.Record(Schema.String, Schema.Json),
});
export interface ResourceIncident extends Schema.Schema.Type<typeof ResourceIncident> {}

const Saved = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), incidents: Schema.Array(ResourceIncident) }),
);

/** Drops the largest kinds of evidence rather than the record. */
function bounded(evidence: ResourceIncident["evidence"]): ResourceIncident["evidence"] {
  const kept = Object.entries(evidence).sort(
    ([, a], [, b]) => JSON.stringify(a).length - JSON.stringify(b).length,
  );
  const dropped: string[] = [];
  while (JSON.stringify(kept).length > MAX_EVIDENCE_CHARACTERS) dropped.push(kept.pop()![0]);
  return Object.fromEntries(dropped.length ? [...kept, ["droppedForSize", dropped]] : kept);
}

/** The newest violations, kept across restarts and longer than the log keeps its lines. */
export class ResourceIncidents extends Context.Service<
  ResourceIncidents,
  {
    /** Newest first. */
    readonly list: () => Effect.Effect<readonly Summary[]>;
    readonly get: (id: string) => Effect.Effect<ResourceIncident | undefined>;
    readonly add: (incident: ResourceIncident) => Effect.Effect<void>;
  }
>()("cake/services/diagnostics/ResourceIncidents") {}

export const makeResourceIncidentsLive = (stateDirectory: string) =>
  Layer.effect(
    ResourceIncidents,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const lock = yield* Semaphore.make(1);
      const file = path.join(stateDirectory, "resource-incidents.json");
      let incidents: readonly ResourceIncident[] = yield* Effect.gen(function* () {
        if (!(yield* fs.exists(file))) return [];
        return (yield* Schema.decodeUnknownEffect(Saved)(yield* fs.readFileString(file))).incidents;
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Resource incidents are unreadable; starting a new list", cause).pipe(
            Effect.as([]),
          ),
        ),
      );
      return ResourceIncidents.of({
        list: Effect.fn("ResourceIncidents.list")(() =>
          Effect.sync(() => incidents.map((incident) => Struct.omit(incident, ["evidence"]))),
        ),
        get: Effect.fn("ResourceIncidents.get")((id) =>
          Effect.sync(() => incidents.find((incident) => incident.id === id)),
        ),
        add: Effect.fn("ResourceIncidents.add")((incident) =>
          lock.withPermit(
            Effect.gen(function* () {
              incidents = [
                { ...incident, evidence: bounded(incident.evidence) },
                ...incidents,
              ].slice(0, MAX_INCIDENTS);
              yield* atomicWriteFile(
                fs,
                path,
                file,
                `${JSON.stringify({ version: 1, incidents }, null, 1)}\n`,
                (_, cause) => cause,
              ).pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("Could not save the resource incident", cause),
                ),
              );
            }),
          ),
        ),
      });
    }),
  );
