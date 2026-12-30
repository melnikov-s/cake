import { Schema } from "effect";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";
import { agentResultView } from "../../contracts/agent/agent-result-view";
import { toJsonValue } from "../../utils/to-json-value";
import {
  type ProjectTodo,
  ProjectTodoListInput,
  ProjectTodoList,
  ProjectTodoDetail,
  ProjectTodoReadInput,
  ProjectTodoReadPage,
  ProjectTodoCreate,
  ProjectTodoCreateInput,
  ProjectTodoUpdate,
  ProjectTodoUpdateInput,
  ProjectTodoUpdates,
  ProjectTodoUpdatesInput,
  ProjectTodoReceipt,
  ProjectTodoSnooze,
  ProjectTodoUnsnooze,
  ProjectTodoSelection,
  PROJECT_TODO_AUTO_COMPLETION_RULE,
  PROJECT_TODO_CLOSING_RULE,
  PROJECT_TODO_CREATION_RULE,
  PROJECT_TODO_DESCRIPTION_GUIDANCE,
  PROJECT_TODO_LINK_GUIDANCE,
  PROJECT_TODO_ATTENTION_GUIDANCE,
  projectTodoCompletionSummary,
  type ProjectTodoReadOutcome,
  type ProjectTodoControl,
  type ProjectTodoReads,
} from "../../contracts/projects/project-todos";
import {
  RANKING_LIMIT,
  TodoRecommendationOrder,
  TodoRecommendInput,
} from "../../contracts/projects/todo-recommendations";
import { todoLink } from "../../contracts/conversations/cake-link";

export function createProjectTodoRecommendationOperation(
  recommend: (input: TodoRecommendInput, signal: AbortSignal) => Promise<TodoRecommendationOrder>,
): CakeOperationDefinition {
  return {
    command: "todos.recommend",
    topic: "todos",
    summary: "Read or change Suggested: interrupted discussions and open to-dos",
    guidance: [
      `Pass up to ${RANKING_LIMIT} open, non-snoozed to-dos of this Project Chat, best first, each with a short reason and a nextStep that the user can do or say. They go before the current order; replace: true drops the rest of it.`,
      "After filing a change of subject, resume: {subjectId, reason, nextStep} suggests the interrupted topic or to-do from this chat's last 48 hours. Summarize the exchange and ask the next decision. No new to-do. Use dismiss: {subjectId} when settled, superseded or deferred. Only priorities the user explicitly set (priority: true on items) come before discussions. Skip still puts either last.",
      "Call it with {} to only read the order. An entry holds for the to-do as it is when you rank it. After any later change to that to-do, the entry keeps its place but is outdated: the user sees a plain fact instead of your reason. So edit to-dos first, then rank, and judge outdated entries again.",
      "A to-do that the user skipped stays at the end, also when you rank it: only its reason is saved. skippedByUser in the result names those. If the user asks for one again, rank it with bringBack: true; never set that on your own.",
      "While any to-do needs attention, the bar above the message box shows only that, as “Needs you”; the order is saved and applies after that, as “Suggested”. To-dos being worked on right now are passed over until that ends, and so are those whose finished work Cake is about to merge, unless you rank them: do not. This never edits a to-do, sends a notification or starts work.",
    ],
    inputSchema: TodoRecommendInput,
    outputSchema: TodoRecommendationOrder,
    examples: [
      { input: {} },
      {
        input: {
          items: [
            {
              id: "00000000-0000-4000-8000-000000000001",
              reason: "It unblocks the release.",
              nextStep: "Test the packaged app on a clean Mac.",
            },
          ],
        },
      },
    ],
    result:
      "`shown` is the subject the composer recommends now: null while any needs attention, or if there is none to act on. `order` has those the user can act on, first to last, and `more` counts the rest. `from` says whose reason it is: discussion (resume a topic or to-do), you, outdated (you ranked it, but the to-do changed since) or rule (Cake's fallback, not ranked). `updatedAt` is when Latest update was last written. `mayBeOld` lists linked sessions that were active after that or are resolved: check them before you say that the to-do waits for the user, then correct or close it, and rank again. `skippedByUser`, if present, lists the subjects that stay at the end because the user skipped them.",
    async execute(input, { signal }) {
      return recommend(await Schema.decodeUnknownPromise(TodoRecommendInput)(input), signal);
    },
  };
}

/** About the length that every other command's text is cut at. */
const READ_PAGE_CHARACTERS = 24_000;

/** As many of these to-dos as one answer holds, in the order asked, and each of them once. */
function readPage(
  outcomes: readonly ProjectTodoReadOutcome[],
  offset: number,
  detail: boolean,
): ProjectTodoReadPage {
  const items = new Map<string, ProjectTodoDetail>();
  const failed: { id: string; error: string }[] = [];
  let next = offset;
  let characters = 0;
  for (const outcome of outcomes.slice(offset)) {
    if ("todo" in outcome) {
      const todo = { ...outcome.todo, deepLink: todoLink(outcome.todo.id) };
      // The table names fields once, so this is a little more than the row takes.
      characters += items.has(todo.id)
        ? 0
        : JSON.stringify(agentResultView("todos.read", toJsonValue(todo), { detail })).length;
      if (characters > READ_PAGE_CHARACTERS && next > offset) break;
      items.set(todo.id, todo);
    } else {
      characters += JSON.stringify(outcome).length;
      if (characters > READ_PAGE_CHARACTERS && next > offset) break;
      failed.push(outcome);
    }
    next++;
  }
  return {
    items: [...items.values()],
    failed,
    total: outcomes.length,
    offset,
    nextOffset: next < outcomes.length ? next : null,
  };
}

const guidance = [
  `${PROJECT_TODO_AUTO_COMPLETION_RULE} Run sessions.resolve, then edit only title, Latest update (description), or stored status if needed.`,
  `${PROJECT_TODO_CREATION_RULE} No polling/wakes merely for open items.`,
  "Lists and title searches default to open (Needs attention, Active and Snoozed). Use state=done or category=done for the archive, state=all for open then archived. Totals and offsets reflect these filters. Limit defaults to 20; any positive safe integer is accepted, with up to 1,000 results per page. Continue with nextOffset. For reconciliation use todos.list with state=open, view=reconciliation, then todos.update-many in batches of at most 50 with expectedRevision per item. No transcript reads or per-session inspection needed.",
  "Reconciliation sessions contain canonical required session IDs and authoritative effective resolved (null means unknown), not execution done/stopped. All actual session associations must resolve before automatic closure, including historical items and late associations. Source/report links are context: they never veto completion and source-only discussion items remain open. Reports/run completion never close items.",
  `${PROJECT_TODO_CLOSING_RULE} Restore reopens session-linked Done, except Human Done. Agent to-do edits never resolve/restore, stop, delete or merge sessions. Human Mark done resolves required linked sessions first and exposes blockers without claiming Done. Cake reconciles linked Open items automatically; no assistant update, report acknowledgment, polling or wake is required.`,
  "remainingWork records implementation/review context; null clears it. While set it holds the item open after all required sessions resolve, as do needsAttention and an explicit state=open on session-linked work (heldOpen, cleared when a new session is linked). Clear remainingWork before agent completion. Link required follow-up sessions before resolving current work; sessions.create with todoId reopens session-completed work for the next wave, never Human Done. Never close then reopen for phase changes. Read details by ID only when needed, several with one todos.read {ids}. Pass expectedRevision; on revision conflict reread; preserve explicit user closure/reopen. state=done on an already-done item is a no-op for state: alone it commits nothing; other edits still apply, including when the only change since your revision was that completion (for example by sessions.resolve). The receipt note says why it was already done; any other intervening change is a conflict. Association updates replace the complete merged list. Mutations return compact committed receipts; detail=true opts into content.",
  "Only on a user compaction request, collect the requested items’ session associations (including session IDs in cake://session source/message/report links) and use sessions.compact-batch. Report unlinked items and per-session outcomes. Agent Done is not session resolution; no to-do completion automatically triggers compaction.",
] as const;

const readOne = async (
  control: ProjectTodoReads,
  id: string,
  signal: AbortSignal,
): Promise<ProjectTodoDetail> => {
  const [outcome] = await control.read([id], signal);
  if (outcome && "todo" in outcome) return outcome.todo;
  throw new Error(outcome?.error ?? `Unknown to-do reference: ${id}`);
};

/** The commands that only read. A read-only subagent gets these and no other. */
export const createProjectTodoReadOperations = (
  control: ProjectTodoReads,
): CakeOperationDefinition[] => [
  {
    command: "todos.list",
    topic: "todos",
    summary: "List open to-dos; request state=done for archived or state=all for both",
    guidance: [
      guidance[2],
      guidance[3],
      "In global Cake Chat, pass the exact registered projectPath to list that Project's own to-dos.",
    ],
    inputSchema: ProjectTodoListInput,
    outputSchema: ProjectTodoList,
    examples: [{ input: {} }, { input: { state: "open", view: "reconciliation", limit: 50 } }],
    result:
      "id/revision/state/title rows, total, and next=N to pass as offset. needsAttention, attentionReason, attentionRequestId, remainingWork, heldOpen and snoozedUntil are columns only if a row has one; needsAttention 0 beside a reason means it was answered or cleared. reconciliation adds sessions as id=resolved, unresolved or unknown.",
    async execute(input, context) {
      const request = await Schema.decodeUnknownPromise(ProjectTodoListInput)(input);
      const page = await control.list(request, context.signal);
      // Reconciliation pages are long and for bookkeeping, not for showing to the user.
      if (request.view === "reconciliation") return page;
      return {
        ...page,
        items: page.items.map((item) => ({ ...item, deepLink: todoLink(item.id) })),
      };
    },
  },
  {
    command: "todos.read",
    topic: "todos",
    summary: "Read details of one to-do or several",
    guidance: [
      "Pass id for one, or ids for up to 50 in one call instead of a call for each. The answer keeps the order of ids, and names each ID that it could not read without losing the others.",
      "If next=N ends the first line, the rest did not fit: repeat the call with the same ids and offset N.",
      "Exact details by ID, including archived to-dos; use todos.list for discovery and reconciliation.",
      guidance[6],
    ],
    inputSchema: ProjectTodoReadInput,
    outputSchema: Schema.Union([ProjectTodoReadPage, ProjectTodoDetail]),
    // Several to-dos are paged above, so nothing is cut.
    truncateResultText: false,
    examples: [
      {
        input: {
          ids: ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"],
        },
      },
      { input: { id: "00000000-0000-4000-8000-000000000001" } },
    ],
    result:
      "Exact Latest update (description), state, revision and links; session links say whether the session is resolved (null means unknown). Without needsAttention, there is no request. detail=true adds dates, automatic response refs and completion bookkeeping. ids give one row per to-do with a column for each field that one of them has (- means none; text with line breaks or quotes is JSON-quoted; associations are JSON), then a row with id and error for each one that failed; JSON callers get {items, failed, total, offset, nextOffset}.",
    async execute(input, context) {
      const request = await Schema.decodeUnknownPromise(ProjectTodoReadInput)(input);
      if (request.ids)
        return readPage(
          await control.read(request.ids, context.signal),
          request.offset ?? 0,
          request.detail ?? false,
        );
      const id = request.id ?? "";
      return { ...(await readOne(control, id, context.signal)), deepLink: todoLink(id) };
    },
  },
];

export function createProjectTodoOperations(
  control: ProjectTodoControl,
): CakeOperationDefinition[] {
  const detail = Schema.optionalKey(Schema.Boolean);
  // Was the item already done before this call? It was completed by this call only if an
  // agent completed it exactly at the next revision.
  const alreadyDoneNote = (
    item: ProjectTodo,
    input: Partial<ProjectTodoUpdate>,
  ): string | undefined => {
    if (input.state !== "done" || item.state !== "done" || input.expectedRevision === undefined)
      return undefined;
    if (item.completion?.by === "agent" && item.completion.revision === input.expectedRevision + 1)
      return undefined;
    const why = projectTodoCompletionSummary(item);
    const edits = [
      input.title,
      input.description,
      input.status,
      input.remainingWork,
      input.associations,
      input.needsAttention,
      input.attentionReason,
      input.attentionRequestId,
      input.snoozedUntil,
    ].some((value) => value !== undefined);
    return edits
      ? `Already done (${why}); state unchanged and your other edits were applied.`
      : `Already done (${why}); nothing changed.`;
  };
  /** Why a request in this call is not shown. Every refusal must reach the agent. */
  const refusedAttention = (item: ProjectTodo, input: Partial<ProjectTodoUpdate>) => {
    if (input.needsAttention !== true || item.needsAttention) return undefined;
    if (item.state === "done")
      return "needsAttention was not set: the to-do is done, and a done to-do cannot ask for attention. If it must ask, reopen it with state=open in the same call as the request.";
    const request = item.attentionRequestId
      ? `request ${JSON.stringify(item.attentionRequestId)}`
      : "a request with this attentionReason";
    return `needsAttention was not set: ${request} was already dismissed, answered or cleared, and repeating it does not show it again. Only a genuinely new request, with a new attentionRequestId, can ask again.`;
  };
  const receiptNote = (item: ProjectTodo, input: Partial<ProjectTodoUpdate>) => {
    const notes = [alreadyDoneNote(item, input), refusedAttention(item, input)].filter(Boolean);
    return notes.length ? { note: notes.join(" ") } : null;
  };
  const receipt = async (
    item: ProjectTodo,
    input: Partial<ProjectTodoUpdate>,
    includeDetail: boolean | undefined,
    signal: AbortSignal,
    { created, linked = created }: { created?: boolean; linked?: boolean } = {},
  ) => ({
    ...(created ? { id: item.id } : null),
    ...(linked ? { deepLink: todoLink(item.id) } : null),
    revision: item.revision,
    committed: true as const,
    needsAttention: Boolean(item.needsAttention),
    ...(item.attentionReason ? { attentionReason: item.attentionReason } : null),
    ...(item.attentionRequestId ? { attentionRequestId: item.attentionRequestId } : null),
    ...(input.snoozedUntil !== undefined ? { snoozedUntil: item.snoozedUntil ?? null } : null),
    ...(input.state === undefined &&
    item.state === "done" &&
    (created || input.associations !== undefined || input.snoozedUntil !== undefined)
      ? { state: item.state }
      : null),
    ...(input.associations &&
    JSON.stringify(input.associations) !== JSON.stringify(item.associations)
      ? { associations: item.associations }
      : null),
    ...receiptNote(item, input),
    ...(includeDetail ? { detail: await readOne(control, item.id, signal) } : null),
  });
  return [
    {
      command: "todos.select",
      topic: "todos",
      summary: "Set or clear the saved to-do selection",
      guidance: [
        "Pass an active to-do ID in this chat's list, or null to deselect without choosing a replacement. Selecting the same ID is idempotent, not a toggle. Only explicit selection chooses an item; completion and snoozing clear it without replacement.",
        "This operation does not change the user's open conversation, message attribution or work state. Messages sent in an open to-do conversation and direct replies are assigned by Cake.",
      ],
      inputSchema: ProjectTodoSelection,
      outputSchema: ProjectTodoSelection,
      examples: [
        { input: { selectedId: "00000000-0000-4000-8000-000000000001" } },
        { input: { selectedId: null } },
      ],
      result: "Persisted selectedId, or null; no automatic replacement.",
      execute: async (input, context) =>
        control.select(
          await Schema.decodeUnknownPromise(ProjectTodoSelection)(input),
          context.signal,
        ),
    },
    ...createProjectTodoReadOperations(control),
    {
      command: "todos.create",
      topic: "todos",
      summary: "Track ongoing work",
      guidance: [
        guidance[1],
        PROJECT_TODO_ATTENTION_GUIDANCE,
        PROJECT_TODO_DESCRIPTION_GUIDANCE,
        PROJECT_TODO_LINK_GUIDANCE,
        "Already-resolved associated session work closes on creation. Source-only review threads remain open. Returns new id/revision; detail=true opts into content.",
        "In global Cake Chat, pass the exact registered projectPath when the user wants this to-do owned by a project. Omit it for global-only work. Never infer project ownership for older to-dos.",
      ],
      inputSchema: Schema.Struct({ ...ProjectTodoCreateInput.fields, detail }),
      outputSchema: ProjectTodoReceipt,
      examples: [
        {
          input: {
            title: "Fix report-card source names",
            description:
              "The report-card fix passed review. We just need to verify that the cards show the right source names.",
            needsAttention: false,
          },
        },
      ],
      result: "Committed new id/revision, plus unexpected changes; detail only when requested.",
      async execute(input, context) {
        const parsed = await Schema.decodeUnknownPromise(
          Schema.Struct({ ...ProjectTodoCreate.fields, detail }),
        )(input);
        return receipt(
          await control.create(parsed, context.signal),
          parsed,
          parsed.detail,
          context.signal,
          { created: true },
        );
      },
    },
    {
      command: "todos.update",
      topic: "todos",
      summary: "Edit to-do with revision check",
      guidance: [
        guidance[0],
        guidance[4],
        guidance[5],
        PROJECT_TODO_ATTENTION_GUIDANCE,
        PROJECT_TODO_DESCRIPTION_GUIDANCE,
        PROJECT_TODO_LINK_GUIDANCE,
      ],
      inputSchema: Schema.Struct({ ...ProjectTodoUpdateInput.fields, detail }),
      outputSchema: ProjectTodoReceipt,
      examples: [
        {
          input: { id: "00000000-0000-4000-8000-000000000001", expectedRevision: 0, state: "done" },
        },
      ],
      result:
        "Committed new revision, needsAttention while a request is open, and canonicalized or unexpected changes. If a requested needsAttention was not set, note says why. Stale updates fail.",
      async execute(input, context) {
        const parsed = await Schema.decodeUnknownPromise(
          Schema.Struct({ ...ProjectTodoUpdate.fields, detail }),
        )(input);
        return receipt(
          await control.update(parsed, context.signal),
          parsed,
          parsed.detail,
          context.signal,
          { linked: true },
        );
      },
    },
    {
      command: "todos.snooze",
      topic: "todos",
      summary: "Hide until future UTC time",
      guidance: [
        "Pass id, expectedRevision and until as a valid future UTC ISO timestamp (YYYY-MM-DDTHH:mm:ss.sssZ). Read the current revision first. Calling again replaces the deadline. Only open items can be snoozed; this never reopens done items.",
        "Snooze changes visibility only, retains attention and expires across restart. No paused execution/reminder/wake. Linked session resolution still completes items.",
      ],
      inputSchema: ProjectTodoSnooze,
      outputSchema: ProjectTodoReceipt,
      examples: [
        {
          input: {
            id: "00000000-0000-4000-8000-000000000001",
            expectedRevision: 0,
            until: "2030-01-01T12:00:00.000Z",
          },
        },
      ],
      result:
        "Committed revision and canonical snoozedUntil, or null if linked resolution completed the item.",
      async execute(input, context) {
        const parsed = await Schema.decodeUnknownPromise(ProjectTodoSnooze)(input);
        const update = {
          id: parsed.id,
          expectedRevision: parsed.expectedRevision,
          snoozedUntil: parsed.until,
        };
        return receipt(await control.update(update, context.signal), update, false, context.signal);
      },
    },
    {
      command: "todos.unsnooze",
      topic: "todos",
      summary: "End snooze",
      guidance: [
        "Pass id and current expectedRevision. Clears the deadline, including before it expires. Done items remain done; this never reopens them or starts any work. No reminder or session wakeup is sent.",
      ],
      inputSchema: ProjectTodoUnsnooze,
      outputSchema: ProjectTodoReceipt,
      examples: [{ input: { id: "00000000-0000-4000-8000-000000000001", expectedRevision: 1 } }],
      result: "Committed revision with snoozedUntil=null; completion state is preserved.",
      async execute(input, context) {
        const parsed = await Schema.decodeUnknownPromise(ProjectTodoUnsnooze)(input);
        const update = { ...parsed, snoozedUntil: null };
        return receipt(await control.update(update, context.signal), update, false, context.signal);
      },
    },
    {
      command: "todos.update-many",
      topic: "todos",
      summary: "Edit up to 50 atomically",
      guidance: [
        "Use one todos.list view=reconciliation read, then this call. Every update requires expectedRevision. All-or-none; stale errors identify the conflict/current revision. Receipts follow input order without echoing IDs.",
        guidance[0],
        PROJECT_TODO_ATTENTION_GUIDANCE,
        PROJECT_TODO_DESCRIPTION_GUIDANCE,
        PROJECT_TODO_LINK_GUIDANCE,
        "All linked sessions resolved closes items. Already-done state is a no-op; restore reopens session-linked Done, except Human Done; agent to-do edits never resolve sessions. Human Mark done resolves required linked sessions first.",
      ],
      inputSchema: Schema.Struct({ updates: ProjectTodoUpdatesInput }),
      outputSchema: Schema.Struct({ receipts: Schema.Array(ProjectTodoReceipt) }),
      examples: [
        {
          input: {
            updates: [
              { id: "00000000-0000-4000-8000-000000000001", expectedRevision: 0, state: "done" },
            ],
          },
        },
      ],
      result:
        "Compact ordered per-item committed new revision receipts. If a requested needsAttention was not set, that receipt's note says why. All-or-none, never partial success.",
      async execute(input, context) {
        const { updates } = await Schema.decodeUnknownPromise(
          Schema.Struct({ updates: ProjectTodoUpdates }),
        )(input);
        const items = await control.updateMany(updates, context.signal);
        return {
          receipts: await Promise.all(
            items.map((item) =>
              receipt(
                item,
                updates.find((update) => update.id === item.id) ?? {},
                false,
                context.signal,
              ),
            ),
          ),
        };
      },
    },
  ];
}
