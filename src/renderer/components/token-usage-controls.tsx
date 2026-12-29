import { observer } from "r-state-tree/react";
import type { TokenUsagePeriod } from "../../contracts/models/token-usage";
import type { TokenUsageStore } from "../stores/TokenUsageStore";
import { SegmentedControlButton, SegmentedControlGroup } from "./ui/segmented-control";
import { Select } from "./ui/select";

const periods = {
  today: "Today",
  "7-days": "Last 7 days",
  "30-days": "Last 30 days",
} satisfies Record<TokenUsagePeriod, string>;
const isPeriod = (value: string | undefined): value is TokenUsagePeriod =>
  value !== undefined && value in periods;

export const TokenUsageControls = observer(function TokenUsageControls({
  store,
}: {
  store: TokenUsageStore;
}) {
  const metric = store.shownMetric;
  return (
    <>
      <SegmentedControlGroup aria-label="Measure">
        <SegmentedControlButton
          active={metric === "cost"}
          disabled={metric !== store.metric}
          className="disabled:opacity-40"
          onClick={() => store.setMetric("cost")}
        >
          API cost
        </SegmentedControlButton>
        <SegmentedControlButton
          active={metric === "tokens"}
          onClick={() => store.setMetric("tokens")}
        >
          Total tokens
        </SegmentedControlButton>
      </SegmentedControlGroup>
      <Select
        aria-label="Period"
        className="h-8.5 w-auto shrink-0 max-[620px]:ml-auto"
        value={store.period}
        onChange={({ target }) => {
          const period = Object.keys(periods).find((id) => id === target.value);
          if (isPeriod(period)) store.setPeriod(period);
        }}
      >
        {Object.entries(periods).map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </Select>
    </>
  );
});
