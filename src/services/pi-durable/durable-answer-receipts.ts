import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
  Conversation,
  Cursor,
  Harness,
  Storage,
  SubmissionRecord,
} from "@earendil-works/pi-durable";

/** Legacy generations did not retain their placed inputs. Pi's terminal receipts
 * still identify the complete input set for each answered entry. Read that
 * metadata once per open runtime, only when a page needs it; then maintain it
 * from commits. Neither transcript bodies nor inferred owners are cached. */
export function observeDurableAnswerReceipts(
  harness: Pick<Harness, "observeCommits">,
  conversation: Pick<Conversation, "id">,
  storage: Pick<Storage, "scanSubmissions">,
) {
  type Answers = Map<string, string[] | null>;
  let answers: Answers | undefined;
  const accept = (index: Answers, receipt: SubmissionRecord) => {
    if (
      receipt.conversationId !== conversation.id ||
      receipt.status !== "done" ||
      receipt.type === "write"
    )
      return;
    const key = String(receipt.answer);
    const previous = index.get(key);
    // A continue has no placed original, so it cannot share a task owner.
    if (receipt.type === "continue") index.set(key, null);
    else if (previous !== null) {
      const input = String(receipt.entry);
      if (!previous) index.set(key, [input]);
      else if (!previous.includes(input)) previous.push(input);
    }
  };
  const observation = harness.observeCommits({
    advance({ changes }) {
      if (!answers) return;
      for (const change of changes) if (change.type === "submission") accept(answers, change.value);
    },
    end() {},
  });
  return {
    /** Caller holds this conversation's Session line for a consistent scan;
     * no receipt can settle between reading the last page and publishing the index. */
    async inputsFor(entryId: string): Promise<readonly string[]> {
      if (!answers) {
        const index: Answers = new Map();
        const query = {
          conversationId: conversation.id,
          status: "done",
          order: "ascending",
        } as const;
        let cursor: Cursor | undefined;
        do {
          const page = await storage.scanSubmissions(query, 200, cursor, BACKGROUND_CONTEXT);
          for (const receipt of page.items) accept(index, receipt);
          cursor = page.next;
        } while (cursor !== undefined);
        answers = index;
      }
      return answers.get(entryId) ?? [];
    },
    detach: observation.detach,
  };
}
