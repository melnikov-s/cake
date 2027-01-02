import { useContext, useMemo, useRef } from "react";
import { observer } from "r-state-tree/react";
import { isRoutineUpdate } from "../../utils/agent-activity";
import { UpdateScopeContext } from "./update-scope-context";
import type { UserContentPart } from "../../utils/chat-transcript-items";
import { InlineArtifactContext } from "./inline-artifact-context";
import { Markdown } from "@/components/ai-elements/markdown";
import { Reasoning } from "@/components/ai-elements/reasoning";
import { ShellCommand } from "@/components/ai-elements/shell-command";
import { Tool } from "@/components/ai-elements/tool";
import { WorkLogRunTimer } from "./work-log-run-timer";
import { SentAnnotations } from "./sent-annotations";
import { AnsweredQuestion } from "./answered-question";
import { Badge } from "@/components/ui/badge";
import { AttachmentReference } from "./ui/attachment-reference";
import { IconButton } from "@/components/ui/icon-button";
import { CopyButton } from "@/components/ui/copy-button";
import { BrowserIcon, EditIcon, MarkdownIcon, TreeIcon } from "@/components/ui/icons";
import { Interview } from "@/components/interview";
import { ArtifactHost } from "@/components/artifact-host";
import { InlineArtifactPreview } from "./inline-artifact-preview";
import { CompactionMessage } from "@/components/compaction-message";
import { TranscriptImageAttachment } from "./transcript-image-attachment";
import { isAttachmentImageMimeType } from "../../contracts/conversations/attachment-reference-control";
import { toolImagesAreConversationResults } from "../../utils/cake-tool";
import type { UiPart } from "../../contracts/conversations/session-contract";
import {
  AssistantTextMessage,
  ChatTextMessage,
  type CanonicalTranscriptBehavior,
} from "./chat-message";
import { OpenedTodoRow } from "./opened-todo-row";
import { OriginalMessage } from "./original-message";
import { ReviewRunMessage } from "./chat-transcript-elements";
import { RetryNotice } from "./retry-notice";
import { ContextPill } from "./ui/context-pill";
import { SessionResultNotice } from "./ui/session-result-notice";
import { SessionUpdateEntry } from "./session-update-entry";
import { SkillMessage } from "./skill-message";
import { SourceAttachment } from "./source-attachment";
import { WidgetMessageBody } from "./widget-message";
import { WidgetItemAttachment } from "./widget-item-attachment";
import { SessionMessage } from "./session-message";
import { TranscriptItemBoundary } from "./transcript-item-boundary";
import { artifactKey, linkedFileKey } from "../lib/conversation-files";
import { linkedFileType } from "../../utils/file-parts";
import { TranscriptItemError } from "./transcript-item-error";
import { parseSessionLink } from "../../contracts/conversations/message-reference";
import { subagentTaskTitle } from "../../contracts/subagents/subagent-presentation";
import { parseSubagentLink, subagentLink } from "../../contracts/subagents/subagent-reference";
import { referenceTodoOrigin, resultTodoOrigin } from "../../utils/result-todo-origin";

const artifactReferenceInText =
  /(?:^|\s)cake:\/\/artifact\/[A-Za-z0-9][A-Za-z0-9._:-]*(?:@r[1-9][0-9]*)?(?=$|[\s),.;!?])/;

/** Source identity is independent of the conversation used to navigate to it. */
function messageSourceIdentity(reference: string, behavior: CanonicalTranscriptBehavior) {
  const worker = parseSubagentLink(reference);
  return worker
    ? {
        title: subagentTaskTitle(
          worker.parentSessionId === behavior.subagents?.parentSessionId
            ? behavior.subagents.run(worker.handleId)?.task
            : undefined,
        ),
        href: reference,
      }
    : { sessionId: parseSessionLink(reference)?.sessionId };
}

const TranscriptPartContent = observer(function TranscriptPartContent({
  part,
  behavior,
  workLogItem = false,
  subagentStartPart,
  subagentParts,
  live,
  omitToolDiff,
  userContent,
}: {
  part: Exclude<UiPart, { kind: "annotation" }>;
  userContent?: readonly UserContentPart[];
  behavior: CanonicalTranscriptBehavior;
  /** True when rendered inside a work log, so item expansion follows the global mode. */
  workLogItem?: boolean;
  subagentStartPart?: Extract<UiPart, { kind: "tool" }>;
  subagentParts?: Extract<UiPart, { kind: "tool" }>[];
  /** True while this conversation's runtime may still be producing subagent work. */
  live?: boolean;
  omitToolDiff?: boolean;
}) {
  const updateScope = useContext(UpdateScopeContext);
  if (behavior.plainText && part.kind === "text")
    return (
      <ChatTextMessage
        part={part}
        senderLabel={part.sender && behavior.store.senderLabel(part.sender)}
        onTakeBack={() => behavior.store.takeBackMessage(part.id)}
        plainText
        disclosure={behavior.store.transcriptInteraction.incomingDisclosure(part)}
        messageActions={
          part.text.trim() ? <CopyButton getText={async () => part.text} /> : undefined
        }
      />
    );
  const userMessageRendersAsMarkdown =
    part.kind === "text" && part.role === "user" && part.entryId
      ? behavior.store.transcriptInteraction.userMessageRendersAsMarkdown(
          part.entryId,
          part.renderAs === "markdown",
        )
      : false;
  const hasArtifactReference =
    part.kind === "text" &&
    part.role === "user" &&
    !part.widgetMessage &&
    artifactReferenceInText.test(part.text);
  const userMessageDisplaysAsMarkdown = userMessageRendersAsMarkdown || hasArtifactReference;
  if (part.kind === "text" && part.agentSource) {
    const worker = parseSubagentLink(part.agentSource.href);
    return (
      <ChatTextMessage
        part={part}
        onReply={behavior.onReplyToMessage}
        onOpenSourceLocation={behavior.openSourceLocation}
        sources={behavior.store.messageSources.filter((source) => source.props.partId === part.id)}
        todo={
          behavior.hideTodoAssociations || worker
            ? undefined
            : {
                origin: resultTodoOrigin(
                  part,
                  behavior.messageReferenceSessionId ?? behavior.store.id,
                ),
                todos: behavior.todos,
              }
        }
        disclosure={behavior.store.transcriptInteraction.incomingDisclosure(part)}
        workerTask={
          worker && worker.parentSessionId === behavior.subagents?.parentSessionId
            ? behavior.subagents.run(worker.handleId)?.task
            : undefined
        }
      />
    );
  }
  if (part.kind === "text" && part.subagentReport) {
    const sources = behavior.store.messageSources.filter(
      (source) => source.props.partId === part.id,
    );
    return (
      <ChatTextMessage
        part={part}
        onReply={behavior.onReplyToMessage}
        onOpenSourceLocation={behavior.openSourceLocation}
        disclosure={behavior.store.transcriptInteraction.incomingDisclosure(part)}
        reportSource={{
          href: behavior.messageReferenceSessionId
            ? subagentLink(behavior.messageReferenceSessionId, part.subagentReport.handleId)
            : undefined,
        }}
        sources={sources}
        todo={
          behavior.hideTodoAssociations
            ? undefined
            : {
                origin: resultTodoOrigin(
                  part,
                  behavior.messageReferenceSessionId ?? behavior.store.id,
                ),
                todos: behavior.todos,
              }
        }
      />
    );
  }
  const answer =
    part.kind === "text" && part.role === "user" && !part.text.trim() && userContent?.length === 1
      ? behavior.store.chosenAnswer(
          userContent.flatMap((item) => (item.kind === "annotation" ? item.annotations : [])),
        )
      : undefined;
  const widgetMessage = part.kind === "text" ? part.widgetMessage : undefined;
  // A widget attaches only pictures, and its message shows those itself.
  const attached = widgetMessage
    ? userContent?.filter((item) => item.kind !== "attachment")
    : userContent;
  if (part.kind === "text")
    return part.role === "assistant" || part.crossSession ? (
      <AssistantTextMessage part={part} behavior={behavior} />
    ) : (
      <ChatTextMessage
        part={{
          ...part,
          text: answer?.text ?? part.text,
          renderAs: userMessageDisplaysAsMarkdown ? "markdown" : undefined,
        }}
        senderLabel={part.sender && behavior.store.senderLabel(part.sender)}
        onTakeBack={() => behavior.store.takeBackMessage(part.id)}
        onReply={behavior.onReplyToMessage}
        onOpenSourceLocation={behavior.openSourceLocation}
        body={
          widgetMessage && (
            <WidgetMessageBody
              text={part.text}
              message={widgetMessage}
              images={behavior.store.attachmentImages}
              source={behavior.store.transcriptInteraction.sourceDisclosure(part)}
            />
          )
        }
        beforeContent={
          answer ? (
            <AnsweredQuestion {...answer} sessionId={behavior.messageReferenceSessionId} />
          ) : attached?.length ? (
            <UserMessageContent parts={attached} behavior={behavior} />
          ) : undefined
        }
        messageActions={
          <>
            {(answer?.text ?? part.text.trim()) && (
              <CopyButton getText={async () => answer?.text ?? part.text} />
            )}
            {part.original && <OriginalMessage original={part.original} />}
            {part.entryId &&
              behavior.store.nativeControls &&
              behavior.store.transcriptInteraction.canToggleUserMessageMarkdown &&
              !hasArtifactReference &&
              !widgetMessage && (
                <IconButton
                  tooltip={
                    userMessageRendersAsMarkdown ? "Render as plain text" : "Render as Markdown"
                  }
                  ariaLabel={
                    userMessageRendersAsMarkdown ? "Render as plain text" : "Render as Markdown"
                  }
                  aria-pressed={userMessageRendersAsMarkdown}
                  pressedAppearance="subtle"
                  className="[&>svg]:size-2.75"
                  disabled={behavior.store.transcriptInteraction.updatingUserMessagePresentation.has(
                    part.entryId,
                  )}
                  onClick={() => {
                    if (part.entryId)
                      void behavior.store.transcriptInteraction.setUserMessageMarkdown(
                        part.entryId,
                        !userMessageRendersAsMarkdown,
                      );
                  }}
                >
                  <MarkdownIcon />
                </IconButton>
              )}
            {part.entryId && behavior.onTree && (
              <IconButton
                tooltip="Continue here in session tree"
                ariaLabel="Continue from message in session tree"
                onClick={() => behavior.onTree!(part.entryId!)}
              >
                <TreeIcon />
              </IconButton>
            )}
            {!widgetMessage &&
              part.entryId === behavior.store.lastEditableUserEntryId &&
              behavior.store.canEditLastUserMessage && (
                <IconButton
                  tooltip="Edit message"
                  ariaLabel="Edit latest prompt"
                  onClick={() => behavior.store.editLastUserMessage(part.entryId!)}
                >
                  <EditIcon />
                </IconButton>
              )}
          </>
        }
      />
    );
  if (part.kind === "skill")
    return (
      <SkillMessage
        part={part}
        onOpenSourceLocation={behavior.openSourceLocation}
        actions={
          (part.entryId && behavior.onTree) ||
          (part.entryId === behavior.store.lastEditableUserEntryId &&
            behavior.store.canEditLastUserMessage) ? (
            <>
              {part.entryId && behavior.onTree && (
                <IconButton
                  tooltip="Continue here in session tree"
                  ariaLabel="Continue from message in session tree"
                  onClick={() => behavior.onTree!(part.entryId!)}
                >
                  <TreeIcon />
                </IconButton>
              )}
              {part.entryId === behavior.store.lastEditableUserEntryId &&
                behavior.store.canEditLastUserMessage && (
                  <IconButton
                    tooltip="Edit message"
                    ariaLabel="Edit latest prompt"
                    onClick={() => behavior.store.editLastUserMessage(part.entryId!)}
                  >
                    <EditIcon />
                  </IconButton>
                )}
            </>
          ) : undefined
        }
      />
    );
  if (part.kind === "reasoning")
    return (
      <Reasoning
        open={behavior.store.workLogPresentation.itemOpen(part.id)}
        onToggle={() =>
          behavior.store.workLogPresentation.setItemOpen(
            part.id,
            !behavior.store.workLogPresentation.itemOpen(part.id),
          )
        }
        streaming={part.status === "streaming"}
        hasContent={Boolean(part.text.trim())}
        timeline={workLogItem}
        timer={<WorkLogRunTimer store={behavior.store} partId={part.id} />}
      >
        {behavior.plainText ? (
          <div className="whitespace-pre-wrap break-words">{part.text}</div>
        ) : (
          <Markdown
            streaming={part.status === "streaming"}
            normalizeLatexDelimiters={part.status !== "streaming"}
            onOpenSourceLocation={behavior.openSourceLocation}
          >
            {part.text}
          </Markdown>
        )}
      </Reasoning>
    );
  if (part.kind === "command") return <ShellCommand part={part} timeline={workLogItem} />;
  if (part.kind === "tool") {
    if (part.messageReference) {
      const source = behavior.store.messageSources.find((store) => store.props.partId === part.id);
      if (source)
        return (
          <SessionMessage
            source={messageSourceIdentity(part.messageReference, behavior)}
            sources={[source]}
            todo={
              behavior.hideTodoAssociations
                ? undefined
                : { origin: referenceTodoOrigin(part.messageReference), todos: behavior.todos }
            }
          />
        );
    }
    const interviewId = part.interview?.id;
    if (interviewId) {
      const store = behavior.interviews?.find((candidate) => candidate.record.id === interviewId);
      if (store) return <Interview store={store} inlineWidgets={behavior.inlineWidgets} />;
    }
    const record = part.artifactId
      ? behavior.artifacts?.records.find((candidate) => candidate.artifact.id === part.artifactId)
      : undefined;
    if (part.artifactId && behavior.inlineArtifactPreviews && behavior.inlineWidgets)
      return (
        <InlineArtifactPreview
          reference={
            part.artifactReference ??
            (part.artifactRevision
              ? `cake://artifact/${part.artifactId}@r${part.artifactRevision}`
              : behavior.messageReferenceSessionId
                ? behavior.inlineArtifactPreviews.publicationReference(
                    part.artifactId,
                    behavior.messageReferenceSessionId,
                  )
                : `cake://artifact/${part.artifactId}`)
          }
          stateSessionId={behavior.messageReferenceSessionId}
          store={behavior.inlineArtifactPreviews}
          inlineWidgets={behavior.inlineWidgets}
        />
      );
    if (record)
      return (
        <ArtifactHost
          record={record}
          stateSessionId={behavior.messageReferenceSessionId}
          openedFrom={behavior.messageReferenceSessionId ?? null}
          inlineWidgets={behavior.inlineWidgets}
          onOpenSourceLocation={behavior.openSourceLocation}
          presentation="inline"
          file={artifactKey()}
        />
      );
    return (
      <Tool
        part={part}
        onOpenSourceLocation={behavior.openSourceLocation}
        timer={
          <WorkLogRunTimer
            store={behavior.store}
            partId={part.id}
            startPartId={subagentStartPart?.id}
          />
        }
        subagentStartPart={subagentStartPart}
        subagentParts={subagentParts}
        subagents={behavior.subagents}
        live={live}
        timeline={workLogItem}
        omitDiff={omitToolDiff}
        omitOutputImages={workLogItem && toolImagesAreConversationResults(part)}
        workspacePath={behavior.workspacePath}
        homeDirectory={behavior.store.workLogPresentation.homeDirectory}
        nestedExpansion={
          workLogItem
            ? (partId) => ({
                open: behavior.store.workLogPresentation.itemOpen(partId),
                toggle: () =>
                  behavior.store.workLogPresentation.setItemOpen(
                    partId,
                    !behavior.store.workLogPresentation.itemOpen(partId),
                  ),
              })
            : undefined
        }
        expansion={
          workLogItem
            ? {
                open: behavior.store.workLogPresentation.itemOpen(part.id),
                toggle: () =>
                  behavior.store.workLogPresentation.setItemOpen(
                    part.id,
                    !behavior.store.workLogPresentation.itemOpen(part.id),
                  ),
              }
            : undefined
        }
      />
    );
  }
  if (part.kind === "context") {
    if (part.taskTodoId || part.topic)
      return (
        <OpenedTodoRow
          part={part}
          title={
            part.text ||
            (part.taskTodoId
              ? behavior.todos?.transcriptTodos.get(part.taskTodoId)?.title
              : part.topic?.title)
          }
        />
      );
    const updates = behavior.store.sessionUpdates.filter(
      ({ props }) =>
        props.partId === part.id &&
        (updateScope === "all" ||
          isRoutineUpdate(props.entry, behavior.store.id) === (updateScope === "background")),
    );
    if (updates.length)
      return (
        <SessionResultNotice>
          {updates.map((entry) => (
            <SessionUpdateEntry
              key={entry.props.entry.key}
              store={entry}
              onOpenSourceLocation={behavior.openSourceLocation}
              todos={behavior.hideTodoAssociations ? undefined : behavior.todos}
            />
          ))}
        </SessionResultNotice>
      );
    return (
      <ContextPill
        title={part.title}
        text={part.text}
        onOpenSourceLocation={behavior.openSourceLocation}
      />
    );
  }
  if (part.kind === "attachment")
    return part.attachmentKind === "source" && part.location ? (
      <SourceAttachment
        attachment={{
          name: part.name,
          location: part.location,
          selectedText: part.selectedText,
          comment: part.comment,
        }}
        onOpen={behavior.openSourceLocation}
      />
    ) : (part.attachmentKind === "image" && part.data) ||
      (part.inputReference &&
        behavior.store.attachmentImages &&
        isAttachmentImageMimeType(part.inputReference.mimeType)) ? (
      <TranscriptImageAttachment
        interaction={behavior.store.transcriptInteraction}
        part={part}
        sessionId={behavior.messageReferenceSessionId}
        images={behavior.store.attachmentImages}
      />
    ) : part.attachmentKind === "widget-item" && part.widgetItem ? (
      <WidgetItemAttachment
        presentation="transcript"
        item={{ name: part.name, ...part.widgetItem }}
      />
    ) : part.attachmentKind === "browser" ? (
      <Badge variant="mono" className="w-fit rounded-xl [&>svg]:shrink-0">
        <BrowserIcon />
        {part.selector || part.name}
      </Badge>
    ) : part.inputReference && behavior.messageReferenceSessionId ? (
      <AttachmentReference
        key={`${behavior.messageReferenceSessionId}:${part.inputReference.id}`}
        sessionId={behavior.messageReferenceSessionId}
        reference={part.inputReference}
        store={behavior.store}
      />
    ) : (
      <Badge variant="mono" className="w-fit rounded-xl">
        {part.name}
      </Badge>
    );
  if (part.kind === "review-run")
    return (
      <ReviewRunMessage
        run={part}
        onOpen={behavior.onOpenReviewRun}
        inEditor={behavior.editorAvailable}
      />
    );
  if (part.kind === "compaction")
    return (
      <CompactionMessage
        part={part}
        plainText={behavior.plainText}
        onOpenSourceLocation={behavior.openSourceLocation}
      />
    );
  if (part.itemError)
    return <TranscriptItemError title={part.title} details={part.detail ?? part.title} />;
  return (
    <RetryNotice
      part={part}
      configuration={
        part.tone === "error" && behavior.store.parts.at(-1)?.id === part.id
          ? behavior.store.composerConfiguration
          : undefined
      }
    />
  );
});

/** Reuse canonical previews and part markers in live, inherited and imported turns. */
function UserMessageContent({
  parts,
  behavior,
}: {
  parts: readonly UserContentPart[];
  behavior: CanonicalTranscriptBehavior;
}) {
  return (
    <>
      {parts
        .filter((part) => part.kind === "attachment")
        .map((part) => (
          <TranscriptPart key={part.id} part={part} behavior={behavior} />
        ))}
      <SentAnnotations parts={parts.filter((part) => part.kind === "annotation")} />
    </>
  );
}

/** Tells the viewer of a linked file which message the link is in. */
function useLinkedFileOrigin(behavior: CanonicalTranscriptBehavior, partId: string) {
  const latest = useRef(behavior);
  latest.current = behavior;
  const { openSourceLocation: open } = behavior;
  const openSourceLocation = useMemo<typeof open>(
    () =>
      open &&
      ((location) =>
        open(
          location,
          linkedFileType(location.path)
            ? {
                message: {
                  conversationId: latest.current.store.id,
                  partId,
                  behavior: latest.current,
                },
                file: linkedFileKey(location.path),
              }
            : undefined,
        )),
    [open, partId],
  );
  return useMemo(() => ({ ...behavior, openSourceLocation }), [behavior, openSourceLocation]);
}

/** Marks every rendered transcript part in the DOM so right-click selection
 *  capture can resolve any selectable surface back to its conversation part.
 *  The wrapper is layout-invisible via `display: contents`. */
export const TranscriptPart = observer(function TranscriptPart(props: {
  part: UiPart;
  userContent?: readonly UserContentPart[];
  behavior: CanonicalTranscriptBehavior;
  workLogItem?: boolean;
  subagentStartPart?: Extract<UiPart, { kind: "tool" }>;
  subagentParts?: Extract<UiPart, { kind: "tool" }>[];
  live?: boolean;
  omitToolDiff?: boolean;
}) {
  const { part } = props;
  const behavior = useLinkedFileOrigin(props.behavior, part.id);
  if (part.kind === "annotation")
    return <SentAnnotations parts={[part]} className="ml-auto w-fit max-w-[min(85%,40rem)]" />;
  const attachedSources =
    part.kind === "text" && !part.crossSession && !part.subagentReport && !part.agentSource
      ? behavior.store.messageSources.filter((source) => source.props.partId === part.id)
      : [];
  return (
    <InlineArtifactContext
      value={{
        conversationId: behavior.store.id,
        partId: part.id,
        behavior,
      }}
    >
      <div
        // Pending previews recede, but a system warning or a notice to the user must not.
        className={
          props.part.pendingIncoming && props.part.kind !== "notice"
            ? "not-has-[[data-needs-review=true]]:opacity-50"
            : "contents"
        }
        data-part-id={props.part.id}
        data-pending-incoming={props.part.pendingIncoming || undefined}
        aria-label={props.part.pendingIncoming ? "Pending incoming update" : undefined}
      >
        <TranscriptItemBoundary sessionId={behavior.store.id} part={part}>
          <TranscriptPartContent {...props} part={part} behavior={behavior} />
        </TranscriptItemBoundary>
        {attachedSources.length > 0 && (
          <TranscriptItemBoundary sessionId={behavior.store.id} part={part}>
            <div className="grid min-w-0 gap-2">
              {attachedSources.map((source) => (
                <SessionMessage
                  key={source.props.reference}
                  source={messageSourceIdentity(source.props.reference!, behavior)}
                  sources={[source]}
                  todo={
                    behavior.hideTodoAssociations
                      ? undefined
                      : {
                          origin: referenceTodoOrigin(source.props.reference!),
                          todos: behavior.todos,
                        }
                  }
                />
              ))}
            </div>
          </TranscriptItemBoundary>
        )}
      </div>
    </InlineArtifactContext>
  );
});
