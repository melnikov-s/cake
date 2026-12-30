import { observer } from "r-state-tree/react";
import {
  formatDiskBytes,
  type DiskWritePeriod,
  type DiskWriteReading,
} from "../../contracts/application/disk-writes";
import {
  resourceAlertsText,
  type ResourceIncidentSummary,
} from "../../contracts/application/resource-use";
import type { ResourceUseStore } from "../stores/ResourceUseStore";
import { CpuUse, MemoryUse } from "./settings-process-use";
import { FreezeList, HelperProcesses, NetworkTraffic } from "./settings-resource-monitors";
import { SettingsRow } from "./settings/settings-row";
import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsToggle } from "./settings/settings-toggle";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";

const DAY = 24 * 60 * 60_000;
const since = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function dayLabel({ countedSince }: Pick<DiskWriteReading, "countedSince">) {
  const start = countedSince === null ? undefined : new Date(countedSince);
  return start && Date.now() - start.valueOf() < DAY - 2 * 60 * 60_000
    ? `Since ${since.format(start)}`
    : "Last 24 hours";
}

function Total({ period }: { period: DiskWritePeriod }) {
  return (
    <span className="text-xs font-medium tabular-nums text-foreground">
      {formatDiskBytes(period.bytes)}
    </span>
  );
}

const writesLabel = (writes: number) =>
  `${writes.toLocaleString()} ${writes === 1 ? "write" : "writes"}`;

function DiskWrites({ reading }: { reading: DiskWriteReading }) {
  const { files, bytes } = reading.lastDay;
  const otherBytes = bytes - files.reduce((sum, file) => sum + file.bytes, 0);
  return (
    <>
      {reading.warning && <Callout variant="warning">{reading.warning}</Callout>}
      <SettingsGroup>
        <SettingsRow label="Last hour" control="fit">
          <Total period={reading.lastHour} />
        </SettingsRow>
        <SettingsRow label={dayLabel(reading)} control="fit">
          <Total period={reading.lastDay} />
        </SettingsRow>
        {files.length > 0 && (
          <div className="px-3.5 py-2.5">
            <table className="w-full text-xs">
              <caption className="pb-1.5 text-left font-medium text-foreground">
                Most written files
              </caption>
              <tbody>
                {files.map(({ file, bytes, writes }) => (
                  <tr key={file} className="text-muted-foreground">
                    <th scope="row" className="break-all py-0.5 text-left font-mono font-normal">
                      {file}
                    </th>
                    <td className="whitespace-nowrap py-0.5 pl-4 text-right tabular-nums">
                      {writesLabel(writes)}
                    </td>
                    <td className="w-20 whitespace-nowrap py-0.5 pl-4 text-right tabular-nums text-foreground">
                      {formatDiskBytes(bytes)}
                    </td>
                  </tr>
                ))}
                {otherBytes > 0 && (
                  <tr className="text-muted-foreground">
                    <th scope="row" colSpan={2} className="py-0.5 text-left font-normal">
                      Databases, transcripts and everything else
                    </th>
                    <td className="w-20 whitespace-nowrap py-0.5 pl-4 text-right tabular-nums text-foreground">
                      {formatDiskBytes(otherBytes)}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </SettingsGroup>
    </>
  );
}

function Incidents({ store }: { store: ResourceUseStore }) {
  const incidents = store.reading?.incidents ?? [];
  return (
    <SettingsSection
      titleId="resource-incidents-title"
      title="Recorded problems"
      help="Investigate opens the Project Chat of the project with Cake’s source, or Cake Chat if you have no such project. The recorded evidence is added to its message field. Nothing is sent until you send it."
    >
      {incidents.length === 0 ? (
        store.reading && <p className="text-xs text-muted-foreground">None.</p>
      ) : (
        <SettingsGroup>
          {incidents.map(({ id, at, title, message }: ResourceIncidentSummary) => (
            <SettingsRow
              key={id}
              label={title}
              description={`${since.format(new Date(at))}. ${message}`}
              control="fit"
            >
              <Button variant="outline" size="sm" onClick={() => void store.investigate(id)}>
                Investigate
              </Button>
            </SettingsRow>
          ))}
        </SettingsGroup>
      )}
    </SettingsSection>
  );
}

/** One section per measured resource. */
export const SettingsResourceUseSection = observer(function SettingsResourceUseSection({
  store,
}: {
  store: ResourceUseStore;
}) {
  const { reading } = store;
  const measuring = store.busy && <p className="text-xs text-muted-foreground">Measuring…</p>;
  return (
    <div className="grid gap-5">
      {store.error && <Callout variant="error">{store.error}</Callout>}
      <SettingsGroup>
        <SettingsToggle
          id="setting-resource-alerts"
          label={resourceAlertsText.label}
          description={resourceAlertsText.description}
          help={resourceAlertsText.limits}
          checked={store.alerts}
          disabled={store.savingAlerts}
          onChange={(enabled) => void store.setAlerts(enabled)}
        />
      </SettingsGroup>
      <Incidents store={store} />
      {/* Null where the operating system cannot say. */}
      {reading?.memory !== null && (
        <MemoryUse reading={reading?.memory} dayLabel={dayLabel}>
          {measuring}
        </MemoryUse>
      )}
      {reading?.cpu !== null && (
        <CpuUse reading={reading?.cpu} dayLabel={dayLabel}>
          {measuring}
        </CpuUse>
      )}
      <SettingsSection
        titleId="disk-writes-title"
        title="Disk writes"
        help="What Cake itself writes. Commands and builds that agents run are not included."
      >
        {reading ? <DiskWrites reading={reading.diskWrites} /> : measuring}
      </SettingsSection>
      <NetworkTraffic reading={reading?.network} dayLabel={dayLabel}>
        {measuring}
      </NetworkTraffic>
      {reading?.helpers !== null && (
        <HelperProcesses reading={reading?.helpers}>{measuring}</HelperProcesses>
      )}
      <FreezeList reading={reading?.freezes}>{measuring}</FreezeList>
      <Button
        variant="outline"
        size="sm"
        className="w-fit"
        disabled={store.busy}
        onClick={() => void store.load()}
      >
        Refresh
      </Button>
    </div>
  );
});
