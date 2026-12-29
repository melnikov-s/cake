import { withoutPassiveNotices, type InternalInput } from "../conversations/internal-input";
import {
  artifactTargetFromReminder,
  splitArtifactPresentationReminder,
} from "./artifact-presentation-context";
import {
  noStandaloneArtifacts,
  splitStandaloneArtifactsReminder,
} from "./standalone-artifacts-context";

/** What an agent was last told about the artifacts that the user has open. */
export interface ToldArtifactViews {
  /** It has an artifact target that no later message cleared. */
  readonly target: boolean;
  /** The last note about artifacts in their own windows. Empty if it may have lost that note. */
  readonly standalone: string;
}

interface ArtifactViewMessage {
  readonly text: string;
  /** What the agent knows once it has read the message, if the message still has a note. */
  readonly told?: ToldArtifactViews;
}

export const toldNoArtifactViews: ToldArtifactViews = {
  target: false,
  standalone: noStandaloneArtifacts,
};
/** The next message then says what is open, also if that is nothing. */
export const unknownArtifactViews: ToldArtifactViews = { target: true, standalone: "" };

/** After compaction, a summary can still say that something is open. */
export const forgetArtifactViews = (told: ToldArtifactViews): ToldArtifactViews =>
  told.standalone === noStandaloneArtifacts ? told : { ...told, standalone: "" };

/** Reads one sent message, without its presentation and response mode reminders. */
export function readArtifactViews(
  told: ToldArtifactViews,
  text: string,
  origin?: InternalInput,
): ToldArtifactViews {
  // Attachments and updates can follow the notes in the message, but not in its origin.
  const body = origin?._tag === "UserWithReminders" ? origin.text : text;
  const { reminder } = splitStandaloneArtifactsReminder(
    splitArtifactPresentationReminder(body).text,
  );
  return {
    target: artifactTargetFromReminder(text, origin) ?? told.target,
    // The origin also has a note that was left out because nothing had changed.
    standalone: reminder && text.includes(reminder) ? reminder : told.standalone,
  };
}

/** Leaves out the notes that would tell the agent nothing new. */
export function withArtifactViewChanges(
  text: string,
  told: ToldArtifactViews,
  origin?: InternalInput,
): ArtifactViewMessage {
  const body = withoutPassiveNotices(text, origin);
  const target = splitArtifactPresentationReminder(body);
  const standalone = splitStandaloneArtifactsReminder(target.text);
  const targeted = artifactTargetFromReminder(body);
  const kept = [
    standalone.reminder === told.standalone ? undefined : standalone.reminder,
    // Only an agent that has a target needs to hear that the user left it.
    told.target || targeted ? target.reminder : undefined,
  ].flatMap((reminder) => (reminder ? [`\n\n${reminder}`] : []));
  return {
    text: standalone.text + kept.join("") + text.slice(body.length),
    ...(kept.length
      ? {
          told: {
            target: targeted ?? told.target,
            standalone: standalone.reminder ?? told.standalone,
          },
        }
      : null),
  };
}
