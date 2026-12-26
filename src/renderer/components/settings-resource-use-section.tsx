import { observer } from "r-state-tree/react";
import {
  formatDiskBytes,
  type DiskWritePeriod,
  type DiskWriteReading,
} from "../../contracts/application/disk-writes";
import type { ResourceUseStore } from "../stores/ResourceUseStore";
import { SettingsRow } from "./settings/settings-row";
import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";

const DAY = 24 * 60 * 60_000;
const since = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function dayLabel({ countedSince }: DiskWriteReading) {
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

/** One section per measured resource. */
export const SettingsResourceUseSection = observer(function SettingsResourceUseSection({
  store,
}: {
  store: ResourceUseStore;
}) {
  const { reading } = store;
  return (
    <div className="grid gap-5">
      {store.error && <Callout variant="error">{store.error}</Callout>}
      <SettingsSection
        titleId="disk-writes-title"
        title="Disk writes"
        help="What Cake itself writes. Commands and builds that agents run are not included."
      >
        {reading ? (
          <DiskWrites reading={reading.diskWrites} />
        ) : (
          store.busy && <p className="text-xs text-muted-foreground">Measuring…</p>
        )}
      </SettingsSection>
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
