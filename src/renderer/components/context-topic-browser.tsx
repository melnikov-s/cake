import { useLayoutEffect, useRef } from "react";
import { observer } from "r-state-tree/react";
import type { ProjectTopicPassage } from "../../contracts/cake-chats/project-topic-browse";
import type { ContextTopicBrowserStore } from "../stores/ContextTopicBrowserStore";
import { ContextTopicSource } from "./context-topic-source";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { ArrowLeftIcon, CheckIcon, ChevronIcon, RestoreIcon } from "./ui/icons";
import { LoadingSpinner } from "./ui/loading-state";
import { NavItem } from "./ui/nav-item";
import { SegmentedControlButton, SegmentedControlGroup } from "./ui/segmented-control";

export const ContextTopicBrowser = observer(function ContextTopicBrowser({
  store,
}: {
  store: ContextTopicBrowserStore;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const returnTo = useRef<string | undefined>(undefined);
  const selected = store.selected;
  useLayoutEffect(() => {
    if (selected) heading.current?.focus();
    else if (returnTo.current) {
      const row = list.current?.querySelector<HTMLButtonElement>(
        `[data-topic-id="${returnTo.current}"] button`,
      );
      (row ?? heading.current)?.focus();
      returnTo.current = undefined;
    }
  }, [selected]);

  const failure = store.failure?.request._tag !== "Original" ? store.failure : undefined;
  const error = failure && (
    <Callout variant="error" role="alert" className="my-2">
      <span>{failure.message}</span>
      <Button
        variant="ghost"
        size="sm"
        className="justify-self-start"
        onClick={() => void store.retry()}
      >
        Try again
      </Button>
    </Callout>
  );
  if (!selected) {
    const rows = store.current
      ? [store.current, ...store.topics.filter((topic) => topic.id !== store.current?.id)]
      : store.topics;
    return (
      <section aria-label="Available topic memories" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold outline-none">
            Topics
          </h3>
          <SegmentedControlGroup aria-label="Topic status" size="sm">
            <SegmentedControlButton
              size="sm"
              active={store.state === "active"}
              onClick={() => {
                if (store.state !== "active") void store.refresh("active");
              }}
            >
              Open
            </SegmentedControlButton>
            <SegmentedControlButton
              size="sm"
              active={store.state === "resolved"}
              onClick={() => {
                if (store.state !== "resolved") void store.refresh("resolved");
              }}
            >
              Closed
            </SegmentedControlButton>
          </SegmentedControlGroup>
        </div>
        <p className="text-xs text-muted-foreground">
          Available to recall. Browsing does not add dialogue to model context.
        </p>
        {rows.length > 0 && (
          <ul
            ref={list}
            className="space-y-0.5"
            aria-label={`${store.state === "active" ? "Open" : "Closed"} topics`}
          >
            {rows.map((topic) => (
              <li key={topic.id} data-topic-id={topic.id}>
                <NavItem
                  wholeRowAction
                  className="min-h-9 px-2.5 py-1.5 text-sm text-foreground"
                  label={<span className="wrap-anywhere">{topic.title}</span>}
                  badge={
                    topic.id === store.current?.id && (
                      <Badge size="xs" variant="accent">
                        Current
                      </Badge>
                    )
                  }
                  trailing={
                    <span className="block text-muted-foreground" aria-hidden="true">
                      <ChevronIcon className="-rotate-90" />
                    </span>
                  }
                  onClick={() => {
                    returnTo.current = topic.id;
                    void store.openTopic(topic);
                  }}
                />
              </li>
            ))}
          </ul>
        )}
        {store.loading === "List" && <LoadingSpinner label="Loading topics" />}
        {error}
        {!rows.length && !store.loading && !error && (
          <p className="py-5 text-center text-sm text-muted-foreground">
            No {store.state === "active" ? "open" : "closed"} topics yet.
          </p>
        )}
        {store.nextBefore !== null && (
          <Button
            size="sm"
            variant="ghost"
            disabled={Boolean(store.loading)}
            onClick={() => void store.moreTopics()}
          >
            Load more topics
          </Button>
        )}
      </section>
    );
  }

  const groups: { sessionId: string; passages: ProjectTopicPassage[] }[] = [];
  for (const passage of store.passages) {
    const group = groups.at(-1);
    if (group?.sessionId === passage.sessionId) group.passages.push(passage);
    else groups.push({ sessionId: passage.sessionId, passages: [passage] });
  }
  return (
    <section aria-label="Topic history" className="space-y-3">
      <Button size="sm" variant="ghost" className="-ml-2" onClick={() => void store.showAll()}>
        <ArrowLeftIcon /> All topics
      </Button>
      <div>
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <h3
            ref={heading}
            tabIndex={-1}
            className="text-base font-semibold wrap-anywhere outline-none"
          >
            {selected.title}
          </h3>
          <Badge size="xs" variant={selected.id === store.current?.id ? "accent" : "secondary"}>
            {selected.id === store.current?.id
              ? "Current"
              : selected.state === "active"
                ? "Open"
                : "Closed"}
          </Badge>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            disabled={store.changing}
            onClick={() =>
              void store.setSelectedState(selected.state === "active" ? "resolved" : "active")
            }
          >
            {selected.state === "active" ? <CheckIcon /> : <RestoreIcon />}
            {selected.state === "active" ? "Close topic" : "Reopen topic"}
          </Button>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Linked dialogue in transcript order, grouped by source.
        </p>
        {store.changeError && (
          <Callout variant="error" role="alert" className="mt-2">
            {store.changeError}
          </Callout>
        )}
      </div>
      {groups.map(({ sessionId, passages }) => (
        <ContextTopicSource
          key={sessionId}
          sessionId={sessionId}
          passages={passages}
          store={store}
        />
      ))}
      {store.loading === "History" && <LoadingSpinner label="Loading linked dialogue" />}
      {error}
      {!groups.length && !store.loading && !error && (
        <p className="py-5 text-center text-sm text-muted-foreground">
          {store.nextAfter
            ? "No linked dialogue on this page."
            : "No linked dialogue is available."}
        </p>
      )}
      {store.nextAfter && (
        <Button
          size="sm"
          variant="ghost"
          disabled={Boolean(store.loading)}
          onClick={() => void store.moreHistory()}
        >
          Load more dialogue
        </Button>
      )}
    </section>
  );
});
