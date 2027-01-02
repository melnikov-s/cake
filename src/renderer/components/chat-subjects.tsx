import { useLayoutEffect, useRef } from "react";
import { RootStore } from "../stores/RootStore";
import { observer, useOptionalStore } from "r-state-tree/react";
import {
  CAKE_CHAT_SESSION_ID,
  isProjectChatSessionId,
  cakeChatSideChatParentId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { isChatTopicId, type ChatSubjectView } from "../../contracts/cake-chats/chat-memory";
import { readAnswerTags } from "../../utils/message-answers";
import type { ChatSubjectsStore } from "../stores/ChatSubjectsStore";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { ArrowLeftIcon, ChatIcon, ChevronIcon, NewSessionIcon, TodoIcon } from "./ui/icons";
import { IconButton } from "./ui/icon-button";
import { LoadingSpinner } from "./ui/loading-state";
import { MetaList } from "./ui/meta-list";
import { NavItem } from "./ui/nav-item";
import { ChatTextMessage } from "./chat-message";
import { HistoryEdge } from "./history-edge";

const messageText = ({ role, text }: ChatSubjectsStore["messages"][number]) =>
  role === "assistant" ? readAnswerTags(text).text : text;

const SubjectMessages = observer(function SubjectMessages({
  store,
  scroller,
  subjectId,
  exclude,
}: {
  store: ChatSubjectsStore;
  scroller: HTMLElement | null;
  subjectId: ChatSubjectView["id"];
  exclude?: string;
}) {
  const chatId = cakeChatSideChatParentId(store.sessionId) ?? store.sessionId;
  const messages = exclude
    ? store.messages.filter(
        (message) =>
          message.sourceSessionId !== exclude &&
          !message.sideChatId &&
          (message.chatId === message.sourceSessionId ||
            (message.subjectId === subjectId &&
              (message.chatId === chatId ||
                (!isChatTopicId(subjectId) && message.chatId === CAKE_CHAT_SESSION_ID)))),
      )
    : store.messages;
  return (
    <>
      <HistoryEdge
        side="earlier"
        scroller={scroller}
        page={store.before}
        loading={store.loading && store.readingMore}
        paused={store.loading}
        error={store.readingMore ? store.error : undefined}
        anchor="[data-subject-message]"
        onLoad={() => void store.olderMessages(subjectId)}
        onRetry={() => void store.retry()}
      />
      {messages.length > 0 && (
        <ol className="space-y-3">
          {messages.map((message) =>
            exclude ? (
              <li key={message.id} data-subject-message>
                <ChatTextMessage
                  part={{
                    id: message.key,
                    kind: "text",
                    role: message.role,
                    text: messageText(message),
                    status: "complete",
                  }}
                />
              </li>
            ) : (
              <li
                key={`${message.chatId}:${message.key}`}
                data-subject-message
                className="space-y-1"
              >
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
                  {messageText(message)}
                </blockquote>
              </li>
            ),
          )}
        </ol>
      )}
    </>
  );
});

export const SubjectHistory = observer(function SubjectHistory({
  store,
  subjectId,
  exclude,
  scroller,
}: {
  store: ChatSubjectsStore;
  subjectId: ChatSubjectView["id"];
  exclude: string;
  scroller: HTMLElement | null;
}) {
  useLayoutEffect(() => {
    void store.loadMessages(subjectId);
    return () => {
      if (!store.signal.aborted) store.close();
    };
  }, [store, subjectId]);
  return (
    <section className="mx-auto w-full max-w-3xl space-y-3 py-4" aria-label="Subject history">
      <SubjectMessages
        store={store}
        subjectId={store.redirectedSubjectId ?? subjectId}
        exclude={exclude}
        scroller={scroller}
      />
      {!store.readingMore && store.loading && <LoadingSpinner label="Loading messages" />}
      {!store.readingMore && store.error && (
        <Callout variant="error" role="alert">
          {store.error}
          <Button size="sm" variant="ghost" onClick={() => void store.retry()}>
            Try again
          </Button>
        </Callout>
      )}
    </section>
  );
});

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
  const root = useOptionalStore(RootStore);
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
                        role="img"
                        aria-label={subject.kind === "todo" ? "To-do" : "Topic"}
                        data-tooltip={subject.kind === "todo" ? "To-do" : "Topic"}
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
          {root && isProjectChatSessionId(store.sessionId) && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => void root.navigationStore.showSubject(chatId, selected)}
              >
                Focus
              </Button>
              <IconButton
                tooltip="Continue in a new session"
                onClick={() => root.navigationStore.continueSubject(chatId, selected)}
              >
                <NewSessionIcon />
              </IconButton>
            </div>
          )}
        </div>
      </div>
      <SubjectMessages store={store} scroller={scroller} subjectId={selected.id} />
      {status}
    </section>
  );
});
