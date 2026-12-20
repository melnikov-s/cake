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
      messages.push({ role: "assistant", id: `response:${turnId}`, text, turnId });
      emit({ type: "snapshot", snapshot: snapshot() });
      emit({ type: "settled", outcome: "complete", turnId, result: text });
    }
    return {
      async submit(input) {
        if (input.delivery === "follow-up") pending.push(input);
        else consume(input);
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
