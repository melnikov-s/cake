import { useId, useRef } from "react";
import { observer } from "r-state-tree/react";
import type { BackgroundJob } from "../../contracts/conversations/background-work";
import { useNewestLine } from "../hooks/use-newest-line";
import { useNow } from "../hooks/use-now";
import {
  backgroundJobName,
  backgroundJobsDotStatus,
  backgroundJobTime,
  shortDuration,
} from "../lib/background-jobs";
import { cn } from "../lib/utils";
import type { BackgroundJobsStore } from "../stores/BackgroundJobsStore";
import { fencedCode, Markdown } from "./ai-elements/markdown";
import { Button } from "./ui/button";
import { ChevronIcon } from "./ui/icons";
import { MetaList } from "./ui/meta-list";
import { StatusDot, statusDotGapClassName } from "./ui/status-dot";

const rowClassName = cn(
  "-ml-2.5 flex h-auto min-h-7 max-w-[calc(100%+0.625rem)] items-center justify-start rounded-[8px] px-2.5 py-1 text-xs font-medium text-foreground phone:min-h-11",
  statusDotGapClassName,
);

function JobFacts({ job, lastOutputAt }: { job: BackgroundJob; lastOutputAt?: number }) {
  const now = useNow();
  return (
    <MetaList
      className="shrink-0 font-normal text-muted-foreground tabular-nums"
      items={[
        backgroundJobTime(job, now),
        lastOutputAt !== undefined && `Last output ${shortDuration(now - lastOutputAt)} ago`,
      ]}
    />
  );
}

function JobOutput({ text }: { text: string }) {
  const container = useRef<HTMLDivElement>(null);
  useNewestLine(container);
  return (
    <div ref={container}>
      <Markdown className="text-xs [&_[data-slot=code-snippet]]:my-1 [&_[data-streamdown=code-block-body]]:max-h-56 [&_[data-streamdown=code-block-body]]:overflow-y-auto phone:[&_[data-streamdown=code-block-body]]:max-h-44">
        {fencedCode(text, "text noLineNumbers")}
      </Markdown>
    </div>
  );
}

const JobRow = observer(function JobRow({
  store,
  job,
}: {
  store: BackgroundJobsStore;
  job: BackgroundJob;
}) {
  const outputId = useId();
  const output = store.output(job.id);
  const name = backgroundJobName(job);
  const line = (
    <>
      <StatusDot status={backgroundJobsDotStatus([job])} />
      <span className="flex min-w-0 items-baseline gap-x-3 phone:flex-col phone:items-start">
        <span className="max-w-full min-w-0 truncate">{name}</span>
        <JobFacts job={job} lastOutputAt={store.lastOutputAt(job.id)} />
      </span>
    </>
  );
  return (
    <div role="listitem" data-slot="background-job" data-state={job.state} className="min-w-0">
      {job.hasOutput ? (
        <Button
          variant="ghost"
          iconSize="inline"
          aria-expanded={output !== undefined}
          aria-controls={output && outputId}
          title={name}
          className={cn(rowClassName, "hover:bg-foreground/[0.05]")}
          onClick={() => store.toggle(job.id)}
        >
          {line}
          <ChevronIcon
            className={cn(
              "shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
              !output && "-rotate-90",
            )}
          />
        </Button>
      ) : (
        <div title={name} className={rowClassName}>
          {line}
        </div>
      )}
      {output && (
        <div
          id={outputId}
          role="group"
          aria-label={`Output of ${name}`}
          className="pb-2 pl-[15px] text-xs text-muted-foreground"
        >
          {output.unreadable ? (
            <p role="status">Cake can’t read this output.</p>
          ) : output.text ? (
            <JobOutput text={output.text} />
          ) : (
            output.text === "" && <p role="status">No output yet</p>
          )}
        </div>
      )}
    </div>
  );
});

/** What the session left running, after its last message. */
export const BackgroundJobRows = observer(function BackgroundJobRows({
  store,
}: {
  store: BackgroundJobsStore;
}) {
  const { jobs } = store;
  if (!jobs.length) return null;
  return (
    <div
      role="list"
      aria-label="Background jobs"
      data-slot="background-jobs"
      className="-mx-5.5 grid min-w-0 gap-0.5 pb-2 phone:mx-0 phone:px-0.5"
    >
      {jobs.map((job) => (
        <JobRow key={job.id} store={store} job={job} />
      ))}
    </div>
  );
});
