import { Effect } from "effect";
import {
  type SpeechEndAnswer,
  type SpeechEndModel,
  type SpeechEndProblem,
  type SpeechEndQuestion,
  type SpeechEndScores,
  type SpeechEndVerdict,
} from "../../contracts/dictation/speech-end";
import { SpeechEndHealth } from "../../services/dictation/SpeechEndHealth";
import { PiModels, type Classification } from "../../services/pi/PiModels";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { utilityModelSelection } from "../utility-work/utilityWork";

/** Below this, a classifier's "finished" is only a guess, and a wrong one cuts the user off. */
const FINISHED_PROBABILITY = 0.7;

/**
 * A complete statement is "unsure", not "finished": it is sent, but only after the usual pause,
 * because people often say several in a row.
 */
const verdicts = {
  finished: "The last sentence is complete, and it is a request, a question or an answer.",
  unfinished:
    "The last sentence breaks off before it is complete, or they are still thinking, or they announce something, such as questions or points, that has not come yet.",
  unsure:
    "The last sentence is complete, but it only tells something, such as an observation, opinion or plan. Also a lone filler.",
} satisfies Record<SpeechEndVerdict, string>;
const situation = `Someone is speaking to a voice assistant and has just paused. "user" holds their words so far, "assistant" what the assistant said before. Have they finished what they want to say, so that the assistant should answer now? The words come from speech recognition: punctuation is unreliable, and fillers and restarts are normal. A short reply is finished when it answers the assistant's last message.`;
const chatInstructions = `${situation}
Reply with exactly one word:
${Object.entries(verdicts)
  .map(([verdict, meaning]) => `${verdict} - ${meaning}`)
  .join("\n")}`;

export function classifiedVerdict({ choice, probabilities }: Classification): SpeechEndVerdict {
  if (choice !== "finished") return choice === "unfinished" ? "unfinished" : "unsure";
  const { finished = 0, unsure = 0, unfinished = 0 } = probabilities;
  if (finished >= FINISHED_PROBABILITY) return "finished";
  // Too weak to count, so the runner-up decides.
  return unfinished > unsure ? "unfinished" : "unsure";
}

const percent = (probability = 0) => Math.round(Math.max(0, Math.min(1, probability)) * 100);
const scoresOf = ({ probabilities }: Classification): SpeechEndScores => ({
  finished: percent(probabilities.finished),
  unsure: percent(probabilities.unsure),
  unfinished: percent(probabilities.unfinished),
});

/** The first of the three words in a chat model's answer. */
export function statedVerdict(answer: string): SpeechEndVerdict | undefined {
  const word = /\b(?:unfinished|finished|unsure)\b/i.exec(answer)?.[0].toLowerCase();
  return word === "unfinished" || word === "finished" || word === "unsure" ? word : undefined;
}

interface ModelFailure {
  readonly _tag: string;
  readonly message: string;
  readonly category?: string;
}

/** Providers say what is wrong only in their error text, so this reads the usual ones. */
export function speechEndProblem({ _tag, message, category }: ModelFailure): SpeechEndProblem {
  if (_tag === "TimeoutError") return "too-slow";
  if (_tag === "UnauthenticatedPiModelError") return "signed-out";
  if (_tag === "UnknownPiModelError" || _tag === "UnavailablePiModelError") return "model-missing";
  // A refused payment can also be a 403 or 429, so it goes first.
  if (/\b402\b|insufficient[_ ](?:quota|credit|balance|funds)|credits?\b|billing/i.test(message))
    return "no-credit";
  if (category === "authentication" || /\b(?:401|403)\b|api.?key|unauthori[sz]ed/i.test(message))
    return "signed-out";
  if (category === "configuration" || /\b404\b|no endpoints found|model.not.found/i.test(message))
    return "model-missing";
  if (/\b429\b|rate.?limit/i.test(message)) return "busy";
  return /fetch failed|connection error|network|socket|ENOTFOUND|ECONN|EHOSTUNREACH|ETIMEDOUT/i.test(
    message,
  )
    ? "offline"
    : "failed";
}

const keyOf = (model: SpeechEndModel) => JSON.stringify(model);

const ask = Effect.fnUntraced(function* (model: SpeechEndModel, question: SpeechEndQuestion) {
  const models = yield* PiModels;
  const state = { assistant: question.reply, user: question.spoken };
  if (model.kind === "classifier") {
    const answer = yield* models.classify({
      model: { provider: model.provider, modelId: model.modelId },
      state,
      instructions: situation,
      choices: verdicts,
    });
    return { verdict: classifiedVerdict(answer), scores: scoresOf(answer) };
  }
  const verdict = statedVerdict(
    yield* models.complete({
      selection: utilityModelSelection(model),
      instructions: chatInstructions,
      context: JSON.stringify(state),
      maximumOutputCharacters: 64,
    }),
  );
  return verdict && { verdict, scores: null };
});

/**
 * Whether the user has finished talking. A problem is an answer too: the pause then ends as if this
 * were off. Interruption, when the user goes on talking, says nothing about the model.
 */
export const judgeSpeechEnd = Effect.fn("Dictation.judgeSpeechEnd")(function* (
  question: SpeechEndQuestion,
) {
  const model = (yield* ApplicationState).snapshot().speechEndModel;
  const health = yield* SpeechEndHealth;
  const key = model ? keyOf(model) : "";
  const problem = (reason: SpeechEndProblem) =>
    health.status(key).pipe(Effect.map((status): SpeechEndAnswer => ({ problem: reason, status })));
  if (!model) return yield* problem("model-missing");
  const resting = yield* health.resting(key);
  if (resting) return yield* problem(resting);
  const answer = yield* ask(model, question).pipe(
    Effect.timeout(question.timeoutMs),
    Effect.map((given) => given ?? { failure: "failed" as const }),
    Effect.catch((error) => Effect.succeed({ failure: speechEndProblem(error) })),
  );
  if ("failure" in answer) {
    yield* health.failed(key, answer.failure);
    return yield* problem(answer.failure);
  }
  yield* health.worked(key);
  return answer satisfies SpeechEndAnswer;
});

export const speechEndStatus = Effect.fn("Dictation.speechEndStatus")(function* () {
  const model = (yield* ApplicationState).snapshot().speechEndModel;
  return yield* (yield* SpeechEndHealth).status(model ? keyOf(model) : "");
});
