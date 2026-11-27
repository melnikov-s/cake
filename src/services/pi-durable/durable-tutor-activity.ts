import type { AssistantMessage } from "@earendil-works/pi-durable-ai";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { isCanceledAssistantRequest } from "../pi/runtime/message-projection";
import {
  decodeTutorCheckpointTurn,
  isTutorCheckpointTurn,
} from "../../contracts/tutor/tutor-checkpoint";

/** Fixed learner-facing labels. Never interpolate model arguments, results, or submitted prose. */
export function tutorCheckpointActivity(text: string) {
  if (!isTutorCheckpointTurn(text)) return undefined;
  const turn = decodeTutorCheckpointTurn(text);
  switch (turn?._tag) {
    case "Start":
      return turn.kind === "quiz" ? "Started written quiz" : "Started oral exam";
    case "QuizAnswers":
      return "Submitted quiz answers";
    case "OralDefense":
      return "Submitted oral defense";
    case "FinishOral":
      return "Finished oral exam";
    case "ReturnToChat":
      return "Returned to Tutor Chat";
    default:
      return "Assessment action";
  }
}

const toolActivities = new Map([
  ["tutor_get_checkpoint_source", "Read assessment scope"],
  ["tutor_start_quiz", "Prepared written quiz"],
  ["tutor_get_checkpoint_turn", "Read assessment submission"],
  ["tutor_record_quiz_result", "Graded written quiz"],
  ["tutor_start_oral_exam", "Prepared oral exam"],
  ["tutor_update_oral_rubric", "Assessed oral defense"],
  ["tutor_finalize_oral_exam", "Graded oral exam"],
]);

export function tutorActivityPart(id: string, title: string): Extract<UiPart, { kind: "context" }> {
  return { id, kind: "context", title, text: "" };
}

export function projectTutorCheckpointTool(part: Extract<UiPart, { kind: "tool" }>) {
  const activity = toolActivities.get(part.name);
  if (!activity) return undefined;
  const status =
    part.state === "running"
      ? " · in progress"
      : part.state === "error"
        ? " · failed"
        : part.state === "interrupted"
          ? " · interrupted"
          : "";
  const projected = tutorActivityPart(part.id, activity + status);
  return part.originalHistory ? { ...projected, originalHistory: true } : projected;
}

/** The panel owns checkpoint presentation; model prose and reasoning may repeat private keys. */
export function publicTutorCheckpointReply(message: AssistantMessage): AssistantMessage {
  return {
    ...message,
    content: message.content.filter(
      (block) => block.type === "toolCall" && toolActivities.has(block.name),
    ),
    ...(message.errorMessage &&
      !isCanceledAssistantRequest(message.stopReason, message.errorMessage) && {
        errorMessage: "The assessment request did not complete.",
      }),
  };
}
