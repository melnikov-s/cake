import type { ReactNode } from "react";
import { formatDiskBytes } from "../../contracts/application/disk-writes";
import {
  causedByCake,
  placeOf,
  type Freeze,
  type FreezeReading,
} from "../../contracts/application/freezes";
import type { HelperReading } from "../../contracts/application/helper-processes";
import {
  networkBytes,
  type NetworkAmount,
  type NetworkReading,
} from "../../contracts/application/network-use";
import { formatMemory } from "../../contracts/application/process-use";
import { SettingsRow } from "./settings/settings-row";
import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { Callout } from "./ui/callout";

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const number = "whitespace-nowrap py-0.5 pl-4 text-right tabular-nums";

interface MonitorProps<Reading> {
  /** Undefined before the first reading. The heading is there already, so that search finds it. */
  reading: Reading | undefined;
  children?: ReactNode;
}

function Value({ children }: { children: ReactNode }) {
  return <span className="text-xs font-medium tabular-nums text-foreground">{children}</span>;
}

function TrafficRow({
  label,
  amount,
  strong,
}: {
  label: string;
  amount: NetworkAmount;
  strong?: boolean;
}) {
  return (
    <tr className={strong ? "font-medium text-foreground" : "text-muted-foreground"}>
      <th
        scope="row"
        className={`w-full py-0.5 text-left ${strong ? "font-medium" : "font-normal"}`}
      >
        {label}
      </th>
      <td className={number}>{formatDiskBytes(amount.receivedBytes)}</td>
      <td className={number}>{formatDiskBytes(amount.sentBytes)}</td>
      <td className={number}>{amount.connections.toLocaleString()}</td>
    </tr>
  );
}

export function NetworkTraffic({
  reading,
  dayLabel,
  children,
}: MonitorProps<NetworkReading> & { dayLabel(reading: NetworkReading): string }) {
  return (
    <SettingsSection
      titleId="network-use-title"
      title="Network"
      help="What Cake’s main process sends and receives, including requests of agents that run inside it. Pages in the browser and commands or agents in processes of their own are not included. Only amounts are counted, never addresses or contents."
    >
      {reading?.warning && <Callout variant="warning">{reading.warning}</Callout>}
      {reading ? (
        <SettingsGroup>
          <SettingsRow label="Last hour" control="fit">
            <Value>
              {formatDiskBytes(
                networkBytes(reading.lastHour.opened) + networkBytes(reading.lastHour.accepted),
              )}
            </Value>
          </SettingsRow>
          <div className="overflow-x-auto px-3.5 py-2.5">
            <table className="w-full text-xs">
              <thead className="text-muted-foreground">
                <tr>
                  <th scope="col" className="pb-1.5 text-left font-medium text-foreground">
                    {dayLabel(reading)}
                  </th>
                  {["Received", "Sent", "Connections"].map((label) => (
                    <th key={label} scope="col" className={`${number} pb-1.5 font-normal`}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <TrafficRow strong label="Opened by Cake" amount={reading.lastDay.opened} />
                <TrafficRow
                  label="Of that, while no agent worked and nobody used Cake"
                  amount={reading.lastDay.background}
                />
                <TrafficRow
                  strong
                  label="Phones, browsers and other desktops"
                  amount={reading.lastDay.accepted}
                />
              </tbody>
            </table>
          </div>
        </SettingsGroup>
      ) : (
        children
      )}
    </SettingsSection>
  );
}

const reasons = {
  "earlier-run": "Left by an earlier run of Cake",
  "did-not-stop": "Did not stop when Cake told it to",
} as const;

export function HelperProcesses({ reading, children }: MonitorProps<HelperReading>) {
  return (
    <SettingsSection
      titleId="helper-processes-title"
      title="Helper processes"
      help={`Dictation, speech, VS Code, Codex and Antigravity processes that Cake started. One counts as left over after ${reading?.limits.minutes ?? 5} minutes. Cake never stops it by itself, and never looks at other processes.`}
    >
      {reading?.warning && <Callout variant="warning">{reading.warning}</Callout>}
      {reading ? (
        <SettingsGroup>
          <SettingsRow label="In use" control="fit">
            <Value>{reading.running}</Value>
          </SettingsRow>
          <SettingsRow label="Left over" control="fit">
            <Value>{reading.abandoned.length}</Value>
          </SettingsRow>
          {reading.abandoned.map(({ part, pid, startedAt, memoryBytes, reason }) => (
            <SettingsRow
              key={pid}
              label={`${part}, process ${pid}`}
              description={`${reasons[reason]}. Started ${when.format(new Date(startedAt))}.`}
              control="fit"
            >
              <Value>{formatMemory(memoryBytes)}</Value>
            </SettingsRow>
          ))}
        </SettingsGroup>
      ) : (
        children
      )}
    </SettingsSection>
  );
}

const places = { main: "Main process", window: "Window" } as const;

function describeFreeze(freeze: Freeze) {
  const { busy, ended } = freeze;
  const cause = !causedByCake(freeze)
    ? "Cake’s code was not running: an open menu, a system dialog or a busy computer can cause this. Not counted"
    : (placeOf(freeze) ?? (busy ? "Busy, but the code is unknown" : "The code is unknown"));
  return ended ? cause : `${cause}. It had not recovered`;
}

export function FreezeList({ reading, children }: MonitorProps<FreezeReading>) {
  const period = ({ count, longestSeconds }: FreezeReading["lastDay"]) =>
    count ? `${count}, longest ${longestSeconds} s` : "None";
  return (
    <SettingsSection
      titleId="freezes-title"
      title="Freezes"
      help={`Times that Cake’s main process or a visible window did not respond for ${reading?.limits.seconds ?? 5} seconds or more. Sleep and the first half minute after starting are not counted.`}
    >
      {reading?.warning && <Callout variant="warning">{reading.warning}</Callout>}
      {reading && !reading.watchingMain && (
        <p className="text-xs text-muted-foreground">
          The main process is not being watched yet, or cannot be watched on this computer.
        </p>
      )}
      {reading ? (
        <SettingsGroup>
          <SettingsRow label="Last hour" control="fit">
            <Value>{period(reading.lastHour)}</Value>
          </SettingsRow>
          <SettingsRow label="Last 24 hours" control="fit">
            <Value>{period(reading.lastDay)}</Value>
          </SettingsRow>
          {reading.recent.map((freeze) => (
            <SettingsRow
              key={freeze.id}
              label={`${places[freeze.where]}, ${when.format(new Date(freeze.at))}`}
              description={<span className="break-all">{describeFreeze(freeze)}</span>}
              control="fit"
            >
              <Value>{`${freeze.seconds} s`}</Value>
            </SettingsRow>
          ))}
        </SettingsGroup>
      ) : (
        children
      )}
    </SettingsSection>
  );
}
