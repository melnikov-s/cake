import { useLayoutEffect, useRef } from "react";
import { observer } from "r-state-tree/react";
import {
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatParentId,
} from "../../contracts/cake-chats/cake-chat-identity";
import type { ChatSubjectView } from "../../contracts/cake-chats/chat-memory";
import type { ChatSubjectsStore } from "../stores/ChatSubjectsStore";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { ArrowLeftIcon, ChatIcon, ChevronIcon, TodoIcon } from "./ui/icons";
import { LoadingSpinner } from "./ui/loading-state";
import { MetaList } from "./ui/meta-list";
import { NavItem } from "./ui/nav-item";
import { HistoryEdge } from "./history-edge";

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });
const Dates = ({ subject: { createdAt, lastDiscussedAt } }: { subject: ChatSubjectView }) => (
  <MetaList
    className="text-xs text-muted-foreground"
    items={[
      `Created ${day(createdAt)}`,
      lastDiscussedAt !== undefined && `Last discussed ${day(lastDiscussedAt)}`,
    ]}
  />
);

/** What a permanent chat has been about, and what was said. Reading adds nothing to its context. */
export const ChatSubjects = observer(function ChatSubjects({
  store,
  scroller,
}: {
  store: ChatSubjectsStore;
  scroller: HTMLElement | null;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const returnTo = useRef<string | undefined>(undefined);
  const { selected } = store;
  const chatId = cakeChatSideChatParentId(store.sessionId) ?? store.sessionId;
  useLayoutEffect(() => {
    if (selected) heading.current?.focus();
    else if (returnTo.current) {
      list.current
        ?.querySelector<HTMLButtonElement>(`[data-subject-id="${returnTo.current}"] button`)
        ?.focus();
      returnTo.current = undefined;
    }
  }, [selected, store.subjects]);
  const status = !store.readingMore && (
    <>
      {store.loading && (
        <LoadingSpinner label={selected ? "Loading messages" : "Loading subjects"} />
      )}
      {store.error && (
        <Callout variant="error" role="alert">
          <span>{store.error}</span>
          <Button
            variant="ghost"
            size="sm"
            className="justify-self-start"
            onClick={() => void store.retry()}
          >
            Try again
          </Button>
        </Callout>
      )}
    </>
  );
  if (!selected)
    return (
      <section aria-label="Subjects" className="space-y-2">
        <h3 className="text-sm font-semibold">Topics and to-dos</h3>
        {store.subjects.length > 0 && (
          <ul ref={list} className="space-y-0.5" aria-label="Topics and to-dos">
            {store.subjects.map((subject) => (
              <li key={subject.id} data-subject-id={subject.id}>
                <NavItem
                  wholeRowAction
                  className="min-h-9 px-2.5 py-1.5 text-sm text-foreground"
                  label={
                    <span className="flex min-w-0 items-start gap-2">
                      <span
                        className="mt-0.5 shrink-0 text-muted-foreground"
                        title={subject.kind === "todo" ? "To-do" : "Topic"}
                      >
                        {subject.kind === "todo" ? <TodoIcon /> : <ChatIcon />}
                      </span>
                      <span className="min-w-0">
                        <span className="block wrap-anywhere">{subject.title}</span>
                        <Dates subject={subject} />
                      </span>
                    </span>
                  }
                  trailing={
                    <span className="block text-muted-foreground" aria-hidden="true">
                      <ChevronIcon className="-rotate-90" />
                    </span>
                  }
                  onClick={() => {
                    returnTo.current = subject.id;
                    void store.select(subject);
                  }}
                />
              </li>
            ))}
          </ul>
        )}
        {status}
        {!store.subjects.length && !store.loading && !store.error && (
          <p className="py-5 text-center text-sm text-muted-foreground">No messages yet.</p>
        )}
        <HistoryEdge
          side="newer"
          scroller={scroller}
          what="more topics"
          page={store.more ? store.subjects.length : undefined}
          loading={store.loading && store.readingMore}
          paused={store.loading}
          error={store.readingMore ? store.error : undefined}
          onLoad={() => void store.moreSubjects()}
          onRetry={() => void store.retry()}
        />
      </section>
    );
  return (
    <section aria-label="Messages about this subject" className="space-y-3">
      {/* Older messages load above the ones being read, so the subject and the way back stay. */}
      <div className="sticky -top-3 z-10 -mx-4 space-y-3 bg-card px-4 py-3">
        <Button
          size="sm"
          variant="ghost"
          className="-ml-2"
          onClick={() => void store.select(undefined)}
        >
          <ArrowLeftIcon /> Topics and to-dos
        </Button>
        <div>
          <h3
            ref={heading}
            tabIndex={-1}
            className="text-base font-semibold wrap-anywhere outline-none"
          >
            {selected.title}
          </h3>
          <div className="mt-1">
            <Dates subject={selected} />
          </div>
        </div>
      </div>
      <HistoryEdge
        side="earlier"
        scroller={scroller}
        page={store.before}
        loading={store.loading && store.readingMore}
        paused={store.loading}
        error={store.readingMore ? store.error : undefined}
        anchor="[data-subject-message]"
        onLoad={() => void store.olderMessages()}
        onRetry={() => void store.retry()}
      />
      {store.messages.length > 0 && (
        <ol className="space-y-3">
          {store.messages.map((message) => (
            <li key={`${message.chatId}:${message.key}`} data-subject-message className="space-y-1">
              <p className="flex flex-wrap items-baseline gap-x-2 text-xs">
                <span className="font-semibold">
                  {message.role === "user" ? "User" : "Assistant"}
                </span>
                <time
                  className="text-muted-foreground"
                  dateTime={new Date(message.createdAt).toISOString()}
                >
                  {new Date(message.createdAt).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </time>
                {/* A to-do can be discussed in another permanent chat too. */}
                {message.chatId !== chatId && (
                  <span className="text-muted-foreground">
                    {message.chatId === CAKE_CHAT_SESSION_ID ? "Cake Chat" : "Project Chat"}
                  </span>
                )}
              </p>
              <blockquote className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap select-text">
                {message.text}
              </blockquote>
            </li>
          ))}
        </ol>
      )}
      {status}
    </section>
  );
});
