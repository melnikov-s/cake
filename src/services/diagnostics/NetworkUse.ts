import { Context, Effect, Layer, Path, Schema, Semaphore } from "effect";
import { formatDiskBytes } from "../../contracts/application/disk-writes";
import {
  networkBytes,
  networkLimits,
  type NetworkAmount,
  type NetworkPeriod,
  type NetworkReading,
} from "../../contracts/application/network-use";
import type { HostProcesses } from "./HostProcesses";
import { makeWarnings, openMonitorState, SavedWarnings } from "./monitor-state";
import { addTraffic, makeNetworkHistory, noTraffic, SavedNetworkBuckets } from "./network-history";
import { makeNetworkMeter, type NetworkMeter } from "./network-meter";

const SAVE_INTERVAL = 60 * 60_000;
const SavedNetworkUse = Schema.Struct({
  version: Schema.Literal(1),
  buckets: SavedNetworkBuckets,
  warned: SavedWarnings,
});

type Limits = NetworkReading["limits"];
type Cause = "background" | "total";

/** Background traffic first: it says more about the cause than the total does. */
function exceeded(day: NetworkPeriod, limits: Limits): Cause | undefined {
  if (networkBytes(day.background) >= limits.backgroundBytesPerDay) return "background";
  const total = networkBytes(day.opened) + networkBytes(day.accepted);
  return total >= limits.totalBytesPerDay ? "total" : undefined;
}

function warningText(day: NetworkPeriod, cause: Cause | undefined) {
  if (!cause) return null;
  const amounts = ({ receivedBytes, sentBytes }: NetworkAmount) =>
    `${formatDiskBytes(receivedBytes)} received and ${formatDiskBytes(sentBytes)} sent`;
  return cause === "background"
    ? `In the last 24 hours Cake used ${formatDiskBytes(networkBytes(day.background))} of network data while no agent worked and nobody used Cake: ${amounts(day.background)}. Normally that is almost nothing.`
    : `Cake used ${formatDiskBytes(networkBytes(day.opened) + networkBytes(day.accepted))} of network data in the last 24 hours. Its own connections had ${amounts(day.opened)}. That is far more than usual.`;
}

export interface NetworkCheck {
  readonly reading: NetworkReading;
  /** Limits exceeded that the user has not been told about. */
  readonly news: readonly string[];
}

/** The network traffic of Cake's own process. Commands and agents in other processes are not in it. */
export class NetworkUse extends Context.Service<
  NetworkUse,
  {
    readonly read: () => Effect.Effect<NetworkReading>;
    /** The periodic pass: assigns the traffic since the last one, and saves once an hour. */
    readonly check: (state: { readonly agentsWork: boolean }) => Effect.Effect<NetworkCheck>;
  }
>()("cake/services/diagnostics/NetworkUse") {}

export const makeNetworkUseLive = (options: {
  readonly stateDirectory: string;
  readonly host: HostProcesses;
  readonly limits?: Limits;
  readonly meter?: NetworkMeter;
  readonly now?: () => number;
}) =>
  Layer.effect(
    NetworkUse,
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const now = options.now ?? Date.now;
      const limits = options.limits ?? networkLimits;
      const lock = yield* Semaphore.make(1);
      const history = makeNetworkHistory(now);
      const { saved, save } = yield* openMonitorState(
        path.join(options.stateDirectory, "network-use.json"),
        SavedNetworkUse,
      );
      history.restore(saved?.buckets ?? []);
      const warnings = makeWarnings(saved?.warned);
      const meter = options.meter ?? makeNetworkMeter();
      yield* Effect.acquireRelease(Effect.sync(meter.start), () => Effect.sync(meter.stop));
      let recorded = meter.totals();
      let checkedAt = now();
      let savedAt = now();
      let workedBefore = true;

      const since = (current: NetworkAmount, before: NetworkAmount): NetworkAmount => ({
        receivedBytes: current.receivedBytes - before.receivedBytes,
        sentBytes: current.sentBytes - before.sentBytes,
        connections: current.connections - before.connections,
      });
      /** Traffic that no periodic pass has assigned yet. */
      const waiting = (totals = meter.totals()): NetworkPeriod => ({
        opened: since(totals.opened, recorded.opened),
        accepted: since(totals.accepted, recorded.accepted),
        background: noTraffic.background,
      });
      const persist = () => {
        savedAt = now();
        return save({ version: 1, buckets: history.save(), warned: warnings.save() });
      };
      const describe = (extra: NetworkPeriod) => {
        const { countedSince, lastHour, lastDay } = history.periods();
        const day = addTraffic(lastDay, extra);
        const cause = exceeded(day, limits);
        const reading: NetworkReading = {
          countedSince: countedSince === null ? null : new Date(countedSince).toISOString(),
          lastHour: addTraffic(lastHour, extra),
          lastDay: day,
          limits,
          warning: warningText(day, cause),
        };
        return { reading, cause };
      };
      const record = (idle: boolean) => {
        const totals = meter.totals();
        const traffic = waiting(totals);
        recorded = totals;
        history.add(idle ? { ...traffic, background: traffic.opened } : traffic);
      };
      yield* Effect.addFinalizer(() =>
        lock.withPermit(
          Effect.suspend(() => {
            record(false);
            return persist();
          }),
        ),
      );

      return NetworkUse.of({
        read: Effect.fn("NetworkUse.read")(() =>
          lock.withPermit(Effect.sync(() => describe(waiting()).reading)),
        ),
        check: Effect.fn("NetworkUse.check")(({ agentsWork }) =>
          lock.withPermit(
            Effect.gen(function* () {
              const time = now();
              record(!agentsWork && !workedBefore && !options.host.inUse(checkedAt));
              checkedAt = time;
              workedBefore = agentsWork;
              const { reading, cause } = describe(noTraffic);
              const news = warnings.news(cause ? [cause] : [], time);
              if (news.length || time - savedAt >= SAVE_INTERVAL) yield* persist();
              return { reading, news };
            }),
          ),
        ),
      });
    }),
  );
