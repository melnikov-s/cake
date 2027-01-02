import { useId, useRef, type RefObject } from "react";
import { observer } from "r-state-tree/react";
import type {
  BackgroundJob,
  BackgroundJobCommand,
} from "../../contracts/conversations/background-work";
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
import { Button } from "./ui/button";
import { CopyButton } from "./ui/copy-button";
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

/** Not Markdown, which can change text that has fences of its own. This text must be exact. */
function PlainTextBox({
  text,
  label,
  className,
  scroller,
}: {
  text: string;
  label: string;
  className: string;
  scroller?: RefObject<HTMLPreElement | null>;
}) {
  return (
    <div className="relative rounded-md border border-border bg-background">
      <pre
        ref={scroller}
        className={cn(
          "mr-9 overflow-y-auto py-2.5 pr-2 pl-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]",
          className,
        )}
      >
        {text}
      </pre>
      <CopyButton label={label} className="absolute top-1.5 right-1.5" getText={async () => text} />
    </div>
  );
}

function JobOutput({ text }: { text: string }) {
  const scroller = useRef<HTMLPreElement>(null);
  useNewestLine(scroller);
  return (
    <PlainTextBox
      text={text}
      label="output"
      className="max-h-56 phone:max-h-44"
      scroller={scroller}
    />
  );
}

const commandLabels = { command: "Command", task: "Task" } as const;

function JobCommand({
  command: { text, cut },
  label,
}: {
  command: BackgroundJobCommand;
  label: string;
}) {
  return (
    <>
      <PlainTextBox text={text} label={label.toLowerCase()} className="max-h-40" />
      {cut && (
        <p className="mt-1">Cut off after {text.length.toLocaleString("en-US")} characters</p>
      )}
    </>
  );
}

const JobRow = observer(function JobRow({
  store,
  job,
}: {
  store: BackgroundJobsStore;
  job: BackgroundJob;
}) {
  const detailsId = useId();
  const details = store.details(job.id);
  const command = details?.command;
  const output = details?.output;
  const label = job.runs && commandLabels[job.runs];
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
      {job.hasOutput || job.runs ? (
        <Button
          variant="ghost"
          iconSize="inline"
          aria-expanded={details !== undefined}
          aria-controls={details && detailsId}
          data-tooltip={name}
          className={cn(rowClassName, "hover:bg-foreground/[0.05]")}
          onClick={() => store.toggle(job.id)}
        >
          {line}
          <ChevronIcon
            className={cn(
              "shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
              !details && "-rotate-90",
            )}
          />
        </Button>
      ) : (
        <div data-tooltip={name} className={rowClassName}>
          {line}
        </div>
      )}
      {details && (
        <div
          id={detailsId}
          className="grid min-w-0 gap-1.5 pb-2 pl-[15px] text-xs text-muted-foreground"
        >
          {label && command && (
            <div role="group" aria-label={`${label} of ${name}`} className="min-w-0">
              {command === "unreadable" ? (
                <p role="status">Cake can’t read this {label.toLowerCase()}.</p>
              ) : (
                <>
                  <p className="mb-1.5">{label}</p>
                  <JobCommand command={command} label={label} />
                </>
              )}
            </div>
          )}
          {job.hasOutput && (
            <div role="group" aria-label={`Output of ${name}`} className="min-w-0">
              {output === "unreadable" ? (
                <p role="status">Cake can’t read this output.</p>
              ) : output?.text ? (
                <>
                  {label && <p className="mb-1.5">Output</p>}
                  <JobOutput text={output.text} />
                </>
              ) : (
                output && <p role="status">No output yet</p>
              )}
            </div>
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
    // Jobs always bring the activity pill, so the space below keeps the last one clear of it.
    <div
      role="list"
      aria-label="Background jobs"
      data-slot="background-jobs"
      className="-mx-5.5 grid min-w-0 gap-0.5 pb-10 touch:pb-12 phone:mx-0 phone:px-0.5"
    >
      {jobs.map((job) => (
        <JobRow key={job.id} store={store} job={job} />
      ))}
    </div>
  );
});
