import { act } from "@testing-library/react";
import { observer, StoreProvider, useStore } from "r-state-tree/react";
import type { ReactElement } from "react";
import { vi } from "vitest";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import type { InterviewRecord } from "../../../../src/contracts/interviews/interview";
import { AutomationManagementSurface } from "../../../../src/renderer/components/automations/automation-management-surface";
import { ExtensionRequestDialog } from "../../../../src/renderer/components/extension-request-dialog";
import { Interview } from "../../../../src/renderer/components/interview";
import { MergeQueueReturnDialog } from "../../../../src/renderer/components/merge-queue/merge-queue-return-dialog";
import { SemanticReviewView } from "../../../../src/renderer/components/semantic-review-view";
import { TreeNavigationDialog } from "../../../../src/renderer/components/tree-navigation-dialog";
import { RootStore } from "../../../../src/renderer/stores/RootStore";
import { queuePart } from "../prompt-queue-workflow-fixture";
import type { TestClientOverrides } from "../test-client";
import { automation, automationDefinition } from "./automation-fixtures";

/** A form of the app with one field that takes dictation. */
interface DictatedForm {
  /** What the form sends out, as the service gets it. */
  readonly sent: ReturnType<typeof vi.fn>;
  readonly client?: TestClientOverrides;
  readonly parts?: UiPart[];
  /** Shows the form. Returns what it is rendered with, unless the chat has it. */
  open(root: RootStore, sessionId: string): ReactElement | undefined;
  /** Leads to the field once the form is there. */
  readonly enter?: string;
  readonly submit: string;
  readonly close: string;
}
type InterviewFields = Extract<InterviewRecord["request"]["view"], { type: "form" }>["fields"];
export function interviewForm(root: RootStore, sessionId: string, fields: InterviewFields) {
  const session = root.sessionRegistry.findSession(sessionId)!;
  act(() =>
    session.receive({
      type: "interview-requested",
      operationId: "operation",
      interviewRequestId: "request",
      record: {
        id: "call",
        sessionId,
        request: {
          protocol: "cake.request/v1",
          id: "request",
          title: "Interview",
          responseSchema: { type: "object" },
          view: { type: "form", fields },
          fallback: { markdown: "Answer." },
        },
      },
    }),
  );
  return <Interview store={session.conversationSessionStore.interviewStore.find("call")!} />;
}
const options = [
  { value: "a", label: "A" },
  { value: "b", label: "B" },
];
const interviewCase =
  (field: InterviewFields[number]) =>
  (sent = vi.fn(async () => undefined)): DictatedForm => ({
    sent,
    client: { interviews: { respond: sent } },
    open: (root, sessionId) => interviewForm(root, sessionId, [field]),
    submit: "Submit",
    close: "Skip",
  });
const extensionCase =
  (multiline: boolean) =>
  (sent = vi.fn(async () => undefined)): DictatedForm => ({
    sent,
    client: { artifacts: { respondToUi: sent } },
    open(root, sessionId) {
      act(() => {
        root.extensionUiStore.request = {
          operationId: "operation",
          uiRequestId: "request",
          sessionId,
          kind: "text",
          title: "Answer",
          message: "",
          multiline,
        };
      });
      return <ExtensionRequestDialog />;
    },
    submit: "Continue",
    close: "Cancel",
  });

export const dictatedForms: Record<string, () => DictatedForm> = {
  "scheduled message": (sent = vi.fn(async () => ({}) as never)) => ({
    sent,
    client: { scheduledMessages: { schedule: sent } },
    open(root, sessionId) {
      const { chatStore } = root.sessionRegistry.findSession(sessionId)!.conversationSessionStore;
      act(() => chatStore.scheduleMessage!.open());
      return undefined;
    },
    submit: "Schedule",
    close: "Cancel",
  }),
  "queued message": (sent = vi.fn(async () => ({ steering: [], followUp: [] }))) => ({
    sent,
    client: { sessionChats: { updateQueuedMessage: sent } },
    parts: [queuePart(1, "Queued.")],
    open: () => undefined,
    enter: "Edit queued prompt: Queued.",
    submit: "Save",
    close: "Close queued message",
  }),
  "interview text area": interviewCase({ id: "notes", label: "Notes", type: "textarea" }),
  "interview line": interviewCase({ id: "notes", label: "Notes", type: "text" }),
  "interview Other": interviewCase({ id: "notes", label: "Notes", type: "select", options }),
  "interview Other of several": interviewCase({
    id: "notes",
    label: "Notes",
    type: "select",
    multiple: true,
    options,
  }),
  "review output": (sent = vi.fn(async () => undefined)) => ({
    sent,
    open(root, sessionId) {
      vi.spyOn(navigator.clipboard, "writeText").mockImplementation(sent);
      const { semanticReviewStore } = root;
      semanticReviewStore.surface = {
        id: 1,
        sessionId,
        kind: "ready",
        cacheKey: "key",
        checkingRevision: false,
        document: {
          title: "branch",
          parentId: sessionId,
          workspacePath: "/project",
          files: [],
          subjects: [],
          flowLinks: [],
          thread: "thread",
        },
      };
      return <ReviewOverlay />;
    },
    enter: "Complete review",
    submit: "Copy prompt",
    close: "Back to Project Session",
  }),
  "merge queue note": (sent = vi.fn(async () => undefined)) => ({
    sent,
    client: { managedWorktrees: { returnMergeWork: sent } },
    open(root, sessionId) {
      act(() => root.mergeQueueStore.askForNote([sessionId]));
      return <MergeQueueReturnDialog projectPath="/project" />;
    },
    submit: "Request changes",
    close: "Cancel",
  }),
  "branch summary focus": (sent = vi.fn(async () => undefined)) => ({
    sent,
    client: { projectSessions: { navigate: sent } },
    open(root, sessionId) {
      const { commandPaneStore } = root.projectWorkbenchStore;
      act(() => {
        commandPaneStore.requestNavigation("entry");
        commandPaneStore.selectNavigationSummary("custom");
      });
      return (
        <StoreProvider store={root.fullscreenSurfaceStore}>
          <TreeNavigationDialog store={commandPaneStore} />
        </StoreProvider>
      );
    },
    submit: "Continue here",
    close: "Cancel",
  }),
  "automation prompt": (sent = vi.fn(async () => automation())) => ({
    sent,
    client: { automations: { create: sent } },
    open(root, sessionId) {
      const definition = automationDefinition();
      act(() =>
        root.automationsStore.beginCreate({
          ...definition,
          task: { ...definition.task, prompt: "" },
        }),
      );
      return <AutomationManagementSurface />;
    },
    submit: "Create automation",
    close: "All automations",
  }),
  "extension question": extensionCase(false),
  "extension question of several lines": extensionCase(true),
};
const ReviewOverlay = observer(function ReviewOverlay() {
  const state = useStore(RootStore).semanticReviewStore.surface;
  return state ? <SemanticReviewView state={state} /> : null;
});

/** Everything the form sent, to look for words in. */
export const sentBy = (form: DictatedForm) => JSON.stringify(form.sent.mock.calls);
