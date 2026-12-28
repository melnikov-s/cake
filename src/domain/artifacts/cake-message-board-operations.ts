import { Schema } from "effect";
import { BoardDelivery } from "../../contracts/artifacts/board-delivery";
import {
  BoardAppendInput,
  BoardCurrentInput,
  BoardDescription,
  BoardDescriptionPage,
  BoardEntryReceipts,
  BoardPageInput,
  BoardReadInput,
  BoardReadResult,
  BoardSequence,
  BoardSessionId,
  BoardSessionReceipts,
} from "../../contracts/artifacts/message-board";
import type { MessageBoardControl } from "../../contracts/artifacts/message-board-control";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";

/** The desktop keeps the last position for later posts. An agent follows nextAfter until it ends. */
const agentCursor = { nextAfter: Schema.NullOr(Schema.Int) };
const AgentDescriptionPage = Schema.Struct({ ...BoardDescriptionPage.fields, ...agentCursor });
const AgentSessionReceipts = Schema.Struct({ ...BoardSessionReceipts.fields, ...agentCursor });
const agentNextAfter = (page: Pick<BoardDescriptionPage, "nextAfter" | "hasMore">) =>
  page.hasMore ? page.nextAfter : null;

export const createMessageBoardOperations = (
  control: MessageBoardControl,
): CakeOperationDefinition[] => [
  {
    command: "boards.append",
    topic: "boards",
    summary: "Post family coordination",
    guidance: [
      "Family posts reach audience plus root, not author. Routine/completion updates replace current status by author/topic; no wake. assignment/blocker delivers dependent work; no steering unrelated work or acknowledgments. Retry requestId; posting is not execution. Honor stops/cancel/resolve.",
      "Declare event: completion for a quiet result, blocker only for necessary unblocking, and resultKind: ready or investigation. Typed completion facts retain quiet decisions. Never duplicate a board result with a private report.",
    ],
    inputSchema: BoardAppendInput,
    outputSchema: Schema.Struct({
      boardId: Schema.String,
      entry: BoardDescription,
      deliveries: Schema.optionalKey(Schema.Array(BoardDelivery)),
      scheduledRecipients: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
    examples: [
      {
        input: {
          description: "Renderer and backend must use a distinct editor origin",
          body: "The iframe currently shares Cake's origin. Both owners need isolation before integration.",
          audience: ["236e7b8b", "7d87c268"],
          topic: "editor-origin",
        },
      },
    ],
    result:
      "Cake-stamped entry, scheduledRecipients and existing per-recipient batch deliveries. pending is scheduled; admitted is queue intake; notified is confirmed model-request intake—not successful work. entry-receipts shows updated status.",
    limitations: [
      'Audience is required: ["parent"] targets the immediate family parent. Otherwise target affected owners using session references. Use workgroup only for genuinely shared decisions. Only workgroup members may append or be targeted.',
      "Post information that changes another member's work. No routine progress, tool diaries, acknowledgments or duplicate completion reports.",
      "Entries are immutable. Use topic plus supersedes: [sequence, ...] for corrections within the same topic (untagged originals may acquire a topic through a correction). Supersession is recipient-specific; include everyone affected by the old decision. Agent decisions are not user authorization.",
      "Establish types, signatures, file ownership, dependencies and acceptance criteria before dependent implementation. Post changes/discoveries, not repeated contract negotiation.",
      "By default family assignments and their substantive results belong exclusively on this board, not in sessions.send/reply or private side channels. Include the assignment entry, outcome, commit, contract delta, integration action and verification limits; do not duplicate private completion notifications.",
      "Discover members with sessions.list-family. sessions.create-child requires assignment: { description, body } and persists it addressed to the new child before launch. Choose resultDelivery at launch using communication.md: reply for a dependent next action or an answer owed to the user, notification for background review. Reply does not block. Post later coordination and results here. No separate board-create/join operations exist.",
      "Posts do not clear correlated results. Application-owned completion needs no duplicate private wake-up/report. Explicit user exceptions override Cake channel defaults, not security/tool limits.",
    ],
    execute: (input, context) => {
      const decoded = Schema.decodeUnknownSync(BoardAppendInput)(input);
      return control.append({ ...decoded, requestId: decoded.requestId ?? context.toolCallId });
    },
  },
  {
    command: "boards.read-new",
    topic: "boards",
    summary: "List unread descriptions",
    inputSchema: BoardPageInput,
    outputSchema: AgentDescriptionPage,
    examples: [{ input: { limit: 20 } }],
    result: "Descriptions, nextAfter and hasMore; bodies are not marked read.",
    limitations: [
      "Supply nextAfter as after to continue paging until it is null. Omit after to revisit unread entries. Previously read bodies, superseded entries and your own posts are excluded.",
    ],
    execute: async (input) => {
      const page = await control.readNew(Schema.decodeUnknownSync(BoardPageInput)(input));
      if (!page) throw new Error("This session has no Workboard");
      return { ...page, nextAfter: agentNextAfter(page) };
    },
  },
  {
    command: "boards.current",
    topic: "boards",
    summary: "List unsuperseded decisions",
    inputSchema: BoardCurrentInput,
    outputSchema: AgentDescriptionPage,
    examples: [{ input: { topic: "editor-origin", limit: 20 } }],
    result:
      "Default: non-superseded descriptions. view: status for current routed updates by author/topic; history for all originals. Bodies remain opt-in through boards.read.",
    limitations: [
      "Current means not explicitly superseded, not verified or agreed. Multiple live proposals may coexist. Targeted replacements only supersede for their recipients; original entries remain inspectable.",
      "Supply nextAfter as after to continue paging until it is null. Query without after to refresh current decisions after compaction. No read receipt is recorded by this query.",
    ],
    execute: async (input) => {
      const page = await control.current(Schema.decodeUnknownSync(BoardCurrentInput)(input));
      return { ...page, nextAfter: agentNextAfter(page) };
    },
  },
  {
    command: "boards.read",
    topic: "boards",
    summary: "Read entry bodies",
    inputSchema: BoardReadInput,
    outputSchema: BoardReadResult,
    truncateResultText: false,
    examples: [{ input: { sequences: [1, 3] } }],
    result: "Selected immutable bodies; supplied bodies receive agent read receipts.",
    limitations: [
      "At most ten entries per call. Reading is not understanding, agreement, action, or guaranteed memory after compaction.",
    ],
    execute: (input) => control.read(Schema.decodeUnknownSync(BoardReadInput)(input).sequences),
  },
  {
    command: "boards.entry-receipts",
    topic: "boards",
    summary: "Inspect entry receipts",
    inputSchema: Schema.Struct({ sequence: BoardSequence }),
    outputSchema: BoardEntryReceipts,
    examples: [{ input: { sequence: 1 } }],
    result:
      "Description, audience, notification/read receipts and independent per-recipient assignment delivery status; intake is not execution or task completion.",
    execute: (input) =>
      control.entryReceipts(
        Schema.decodeUnknownSync(Schema.Struct({ sequence: BoardSequence }))(input).sequence,
      ),
  },
  {
    command: "boards.session-receipts",
    topic: "boards",
    summary: "Inspect member receipts",
    inputSchema: Schema.Struct({ sessionId: BoardSessionId, ...BoardPageInput.fields }),
    outputSchema: AgentSessionReceipts,
    examples: [{ input: { sessionId: "child-session", limit: 20 } }],
    result:
      "A bounded page of descriptions with receipts; absent timestamps mean no recorded intake.",
    execute: async (input) => {
      const value = Schema.decodeUnknownSync(
        Schema.Struct({ sessionId: BoardSessionId, ...BoardPageInput.fields }),
      )(input);
      const page = await control.sessionReceipts(value.sessionId, value);
      return { ...page, nextAfter: agentNextAfter(page) };
    },
  },
];
