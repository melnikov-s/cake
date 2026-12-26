import type { ReactNode } from "react";
import {
  formatCpu,
  formatMemory,
  type CpuReading,
  type MemoryReading,
  type UseLevels,
} from "../../contracts/application/process-use";
import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { Callout } from "./ui/callout";

const NOT_COUNTED =
  "Agents, commands, terminals, MCP servers, editors and pages in the browser are not included.";

const memoryHelp = {
  footprint: `What Cake itself uses, as in Activity Monitor’s Memory column. ${NOT_COUNTED}`,
  resident: `What Cake itself uses. Memory that its processes share is counted for each of them. ${NOT_COUNTED}`,
} as const;

const number = "whitespace-nowrap py-0.5 pl-4 text-right tabular-nums";

function Row({
  label,
  levels,
  format,
  strong,
}: {
  label: string;
  levels: UseLevels;
  format(value: number): string;
  strong?: boolean;
}) {
  const { now, lastHour, lastDay } = levels;
  return (
    <tr className={strong ? "font-medium text-foreground" : "text-muted-foreground"}>
      <th
        scope="row"
        className={`w-full py-0.5 text-left ${strong ? "font-medium" : "font-normal"}`}
      >
        {label}
      </th>
      {[now, lastHour.average, lastHour.peak, lastDay.average, lastDay.peak].map((value, index) => (
        // Fixed columns: the position is the identity.
        <td key={index} className={number}>
          {format(value)}
        </td>
      ))}
    </tr>
  );
}

function UseTable({
  reading,
  dayLabel,
  format,
}: {
  reading: Pick<MemoryReading, "total" | "parts" | "widgets">;
  dayLabel: string;
  format(value: number): string;
}) {
  return (
    <SettingsGroup>
      <div className="overflow-x-auto px-3.5 py-2.5">
        <table className="w-full text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <td />
              <td />
              <th scope="colgroup" colSpan={2} className={`${number} font-normal`}>
                Last hour
              </th>
              <th scope="colgroup" colSpan={2} className={`${number} font-normal`}>
                {dayLabel}
              </th>
            </tr>
            <tr>
              <td />
              {["Now", "Average", "Peak", "Average", "Peak"].map((label, index) => (
                <th key={index} scope="col" className={`${number} pb-1.5 font-normal`}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <Row strong label="Cake" levels={reading.total} format={format} />
            {reading.parts.map(({ part, ...levels }) => (
              <Row key={part} label={part} levels={levels} format={format} />
            ))}
          </tbody>
          {reading.widgets && (
            <tbody className="border-t border-border/65">
              <Row label="Widgets, not included above" levels={reading.widgets} format={format} />
            </tbody>
          )}
        </table>
      </div>
    </SettingsGroup>
  );
}

interface UseSectionProps<Reading> {
  /** Undefined before the first reading. The heading is there already, so that search finds it. */
  reading: Reading | undefined;
  dayLabel(reading: Reading): string;
  children?: ReactNode;
}

export function MemoryUse({ reading, dayLabel, children }: UseSectionProps<MemoryReading>) {
  return (
    <SettingsSection
      titleId="memory-use-title"
      title="Memory"
      help={memoryHelp[reading?.measure ?? "footprint"]}
    >
      {reading?.warning && <Callout variant="warning">{reading.warning}</Callout>}
      {reading ? (
        <UseTable reading={reading} dayLabel={dayLabel(reading)} format={formatMemory} />
      ) : (
        children
      )}
    </SettingsSection>
  );
}

export function CpuUse({ reading, dayLabel, children }: UseSectionProps<CpuReading>) {
  return (
    <SettingsSection
      titleId="cpu-use-title"
      title="CPU"
      help={`What Cake itself uses. 100% is one processor core, as in Activity Monitor.${reading ? ` This computer has ${reading.cores} cores.` : ""} A peak is the busiest minute. ${NOT_COUNTED}`}
    >
      {reading?.warning && <Callout variant="warning">{reading.warning}</Callout>}
      {reading ? (
        <UseTable reading={reading} dayLabel={dayLabel(reading)} format={formatCpu} />
      ) : (
        children
      )}
    </SettingsSection>
  );
}
