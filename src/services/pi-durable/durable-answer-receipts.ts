import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
  Conversation,
  Cursor,
  Harness,
  Storage,
  SubmissionRecord,
} from "@earendil-works/pi-durable";

type Answers = Map<string, string[] | null>;

function accept(index: Answers, conversationId: Conversation["id"], receipt: SubmissionRecord) {
  if (
    receipt.conversationId !== conversationId ||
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
}

export async function readDurableAnswerReceipts(
  conversationId: Conversation["id"],
  storage: Pick<Storage, "scanSubmissions">,
  context = BACKGROUND_CONTEXT,
) {
  const index: Answers = new Map();
  const query = { conversationId, status: "done", order: "ascending" } as const;
  let cursor: Cursor | undefined;
  do {
    context.abortSignal?.throwIfAborted();
    const page = await storage.scanSubmissions(query, 200, cursor, context);
    for (const receipt of page.items) accept(index, conversationId, receipt);
    cursor = page.next;
  } while (cursor !== undefined);
  return index;
}

/** Legacy generations did not retain their placed inputs. Keep their exact terminal
 * receipts in memory while the owning runtime is open; never cache bodies or owners. */
export function observeDurableAnswerReceipts(
  harness: Pick<Harness, "observeCommits">,
  conversation: Pick<Conversation, "id">,
  storage: Pick<Storage, "scanSubmissions">,
) {
  let answers: Answers | undefined;
  const observation = harness.observeCommits({
    advance({ changes }) {
      if (!answers) return;
      for (const change of changes)
        if (change.type === "submission") accept(answers, conversation.id, change.value);
    },
    end() {},
  });
  return {
    /** Caller holds this conversation's Session line for a consistent scan;
     * no receipt can settle between reading the last page and publishing the index. */
    async inputsFor(entryId: string): Promise<readonly string[]> {
      answers ??= await readDurableAnswerReceipts(conversation.id, storage);
      return answers.get(entryId) ?? [];
    },
    detach: observation.detach,
  };
}
