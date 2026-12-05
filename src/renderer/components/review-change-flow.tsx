import type { ReviewFile, ReviewFlowStep } from "../lib/semantic-review";

type OpenEvidence = (file: ReviewFile, symbol: string) => void;

function Step({ step, open }: { step: ReviewFlowStep; open: OpenEvidence }) {
  return (
    <li className="min-w-0">
      {step.via && (
        <div className="flex items-baseline gap-1.5 px-2.5 py-1 text-xs font-medium text-muted-foreground">
          <span aria-hidden="true">↳</span>
          {step.via}
        </div>
      )}
      <button
        className="block w-full rounded-md border border-border bg-card px-2.5 py-2 text-left hover:bg-muted"
        title={step.file.path}
        onClick={() => open(step.file, step.symbol)}
      >
        <span className="block font-medium [overflow-wrap:anywhere]">{step.label}</span>
        <span className="mt-0.5 block font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {step.symbol}
        </span>
      </button>
      {step.children.length > 0 && (
        <ul className="ml-3 space-y-1.5 border-l border-border pl-3 pt-1.5">
          {step.children.map((child) => (
            <Step key={child.label} step={child} open={open} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function ReviewChangeFlow({ step, open }: { step: ReviewFlowStep; open: OpenEvidence }) {
  return (
    <section aria-label="Change flow" className="max-w-xl space-y-2">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="font-semibold">Change flow</h2>
        <span className="text-xs text-muted-foreground">From Review Chat</span>
      </div>
      <ul>
        <Step step={step} open={open} />
      </ul>
    </section>
  );
}
