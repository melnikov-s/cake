import { splitArtifactPresentationReminder } from "../../../contracts/artifacts/artifact-presentation-context";
import { splitStandaloneArtifactsReminder } from "../../../contracts/artifacts/standalone-artifacts-context";
import {
  responseModeReminderBoundary,
  stripResponseModeReminder,
} from "../../../contracts/conversations/response-mode-reminders";
import { stripPresentationModeReminder } from "../../../contracts/conversations/presentation-mode-reminders";
import {
  projectTodoContextPresentation,
  splitProjectTodoReminder,
} from "../../../contracts/projects/project-todo-context";
import {
  sessionNotificationEntries,
  splitSessionDigestReminder,
} from "../../../contracts/cake-chats/session-digest-reminder";
import { splitReferenceNotifications } from "../../../contracts/conversations/reference-notification";
import {
  splitUpdateBatchReminder,
  updateBatchTitle,
} from "../../../contracts/conversations/update-batch";
import { reviewChatReminder } from "../../../contracts/reviews/review-chat-context";
import { stripChatContext } from "../../../contracts/cake-chats/chat-context";
import type { InternalInput } from "../../../contracts/conversations/internal-input";

export const referenceNotificationsTitle = "Cake · reference notifications";

/** Only remove Cake-owned blocks at their injection boundaries, never user-authored tags. */
export function splitContextReminders(text: string, origin?: InternalInput) {
  const withoutResponse = stripResponseModeReminder(text);
  const withoutMode = stripPresentationModeReminder(withoutResponse);
  // Hidden metadata of a permanent chat, not a transcript context pill.
  const withoutPresentation = stripChatContext(withoutMode);
  const review =
    origin?._tag === "UserWithReminders" && origin.reviewContext
      ? reviewChatReminder(origin.reviewContext)
      : undefined;
  // Review workspace context is hidden metadata, not a transcript context pill.
  const bodyWithContext =
    review && withoutPresentation.startsWith(review)
      ? withoutPresentation.slice(review.length)
      : withoutPresentation;
  const artifact = splitArtifactPresentationReminder(bodyWithContext);
  const standalone = splitStandaloneArtifactsReminder(artifact.text);
  const references = splitReferenceNotifications(standalone.text);
  const digest = splitSessionDigestReminder(references.text);
  const todos = splitProjectTodoReminder(digest.text);
  const batch = splitUpdateBatchReminder(todos.text);
  const body = batch.text;
  const reminders: { title: string; text: string }[] = [];
  if (withoutMode !== withoutResponse) {
    const block = withoutResponse.match(/^<system-reminder>[\s\S]*?<\/system-reminder>/)?.[0];
    if (block) reminders.push({ title: "Cake · presentation mode", text: block });
  }
  if (artifact.reminder)
    reminders.push({ title: "Cake · application view", text: artifact.reminder });
  if (standalone.reminder)
    reminders.push({ title: "Cake · open in its own window", text: standalone.reminder });
  if (references.reminder)
    reminders.push({ title: referenceNotificationsTitle, text: references.reminder });
  if (digest.reminder && sessionNotificationEntries(digest.reminder).length)
    reminders.push({ title: "Cake · session updates", text: digest.reminder });
  if (todos.reminder) reminders.push(projectTodoContextPresentation(todos.reminder));
  if (batch.reminder) reminders.push({ title: updateBatchTitle, text: batch.reminder });
  if (withoutResponse !== text) {
    const block = responseModeReminderBoundary(text)?.reminder;
    if (block) reminders.push({ title: "Cake · response mode", text: block });
  }
  return { text: body, reminders };
}
