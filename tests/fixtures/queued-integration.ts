import type {
  CakeIntegration,
  IntegrationInput,
  IntegrationMessage,
  IntegrationSnapshot,
} from "../../src/integration-sdk";

/** A standalone owner exercising only documented capabilities. No command extensions or presentation data. */
const queued: CakeIntegration = {
  id: "queued",
  name: "Queued",
  capabilities: { queue: true, steer: true },
  async open({ emit }) {
    const messages: IntegrationMessage[] = [];
    const pending: IntegrationInput[] = [];
    let paused = false;
    const snapshot = (): IntegrationSnapshot => ({
      messages: messages.slice(),
      streaming: true,
      queuePaused: paused,
    });
    function index(id: string) {
      const i = pending.findIndex((item) => item.turnId === id);
      if (i < 0) throw new Error("No such queued input");
      return i;
    }
    function consume(input: IntegrationInput) {
      const { turnId } = input;
      const text = input.displayText ?? input.text;
      messages.push({
        role: "assistant",
        id: `response:${turnId}`,
        text,
        turnId,
        timestamp: Date.now(),
      });
      emit({ type: "snapshot", snapshot: snapshot() });
      emit({ type: "settled", outcome: "complete", turnId, result: text });
    }
    return {
      async submit(input) {
        // Steering interrupts now. While busy, a prompt joins the follow-up lane in arrival
        // order; a prompt that resumes a paused queue goes ahead of the held inputs.
        if (input.delivery === "steer") return consume(input);
        const row: IntegrationInput = { ...input, delivery: "follow-up" };
        if (input.delivery === "prompt" && input.metadata?.resumeQueue === true && paused) {
          paused = false;
          pending.unshift(row);
        } else pending.push(row);
      },
      async snapshot() {
        return snapshot();
      },
      queue: {
        async list() {
          return pending.slice();
        },
        async pause(value) {
          paused = value;
        },
        async edit(turnId, text) {
          const i = index(turnId);
          const item = pending[i];
          if (item) pending[i] = { ...item, text, displayText: text };
        },
        async remove(turnId) {
          pending.splice(index(turnId), 1);
          emit({ type: "settled", outcome: "aborted", turnId });
        },
        async steer(turnId) {
          const [item] = pending.splice(index(turnId), 1);
          if (item) consume(item);
        },
      },
      async stop() {},
      async close() {},
    };
  },
};
export default queued;
