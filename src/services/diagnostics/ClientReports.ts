import { Clock, Context, Effect, Layer, Option, Tracer } from "effect";
import type { ClientReport } from "../../contracts/diagnostics/client-report";
import { ClientConnections } from "../clients/ClientConnections";

const HOUR = 60 * 60_000;
/** Apart for desktop windows and browsers, so that a remote client cannot silence a window. */
const MAX_PER_HOUR = 200;
const MAX_PER_MINUTE = 20;

const titles = {
  error: "Window error",
  rejection: "Window error",
  render: "Window crashed",
  startup: "Window could not start",
  request: "Window request failed",
  conversation: "Conversation problem",
  widget: "Widget stopped",
  stroke: "Stroke interrupted",
} as const satisfies Record<ClientReport["kind"], string>;

/** Writes what a window or browser reports to Cake's log, within fixed limits. */
export class ClientReports extends Context.Service<
  ClientReports,
  { readonly record: (connectionId: number, report: ClientReport) => Effect.Effect<void> }
>()("cake/services/diagnostics/ClientReports") {
  static readonly layer = Layer.effect(
    ClientReports,
    Effect.gen(function* () {
      const connections = yield* ClientConnections;
      const written = { desktop: Array<number>(), browser: Array<number>() };
      const dropped = { desktop: 0, browser: 0 };
      return ClientReports.of({
        record: Effect.fn("ClientReports.record")(function* (connectionId, report) {
          const source = connections.kind(connectionId) ?? "browser";
          const now = yield* Clock.currentTimeMillis;
          const recent = written[source].filter((at) => at > now - HOUR);
          written[source] = recent;
          if (
            recent.length >= MAX_PER_HOUR ||
            recent.filter((at) => at > now - 60_000).length >= MAX_PER_MINUTE
          ) {
            dropped[source] += 1;
            return;
          }
          recent.push(now);
          const { kind, agoMs, started, trace, ...details } = report;
          const log = Effect.logWarning(titles[kind], {
            source,
            window: connectionId,
            type: kind,
            ...details,
            ...(trace ? { trace } : null),
            ...(started?.length ? { started: started.join(",") } : null),
            ...(agoMs >= 1_000 ? { agoMs } : null),
            ...(dropped[source] ? { droppedReports: dropped[source] } : null),
          });
          dropped[source] = 0;
          // The log line belongs to the action, never to the request that reports it.
          yield* Effect.updateContext(log, (context: Context.Context<never>) =>
            Context.addOrOmit(
              context,
              Tracer.ParentSpan,
              Option.map(Option.fromUndefinedOr(trace), (traceId) =>
                Tracer.externalSpan({ traceId, spanId: "0".repeat(16) }),
              ),
            ),
          );
        }),
      });
    }),
  );
}
