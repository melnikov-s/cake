import type { ProjectSessionPresentationMode } from "../project-sessions/project-session-presentation";

const reminders = {
  enterVscode: `<system-reminder>
The user has entered embedded VS Code. They may now be looking at the editor. Use Cake's VS Code operations when they would help.
</system-reminder>`,
  enterBrowser: `<system-reminder>
The user has entered Browser Mode. They may now be looking at the embedded browser. Use Cake's browser CDP operations when they would help.
</system-reminder>`,
  returnToNormal: `<system-reminder>
The user has returned to the normal conversation view and is no longer viewing embedded VS Code or Browser Mode.
</system-reminder>`,
} as const;

type Reminder = {
  readonly mode: ProjectSessionPresentationMode;
  readonly content: string;
};

const knownReminders: readonly Reminder[] = [
  { mode: "vscode", content: reminders.enterVscode },
  { mode: "browser", content: reminders.enterBrowser },
  { mode: "normal", content: reminders.returnToNormal },
];

/** Matches a mode Cake no longer has too, so its reminder stays hidden in old messages. */
const anyReminder =
  /^<system-reminder>\nThe user has (?:entered|opened|returned to) [^<]*<\/system-reminder>/;

export function presentationModeFromReminder(
  text: string,
): ProjectSessionPresentationMode | undefined {
  const reminder = anyReminder.exec(text)?.[0];
  if (!reminder) return undefined;
  return knownReminders.find(({ content }) => content === reminder)?.mode ?? "normal";
}

export function stripPresentationModeReminder(text: string): string {
  const reminder = anyReminder.exec(text)?.[0];
  if (!reminder) return text;
  return text.slice(reminder.length).replace(/^\n{1,2}/, "");
}

export function addPresentationModeReminder(
  text: string,
  previousMode: ProjectSessionPresentationMode,
  currentMode: ProjectSessionPresentationMode,
): string {
  if (currentMode === previousMode) return text;
  const reminder = knownReminders.find(({ mode }) => mode === currentMode)?.content;
  if (!reminder) return text;
  return `${reminder}${text ? `\n\n${text}` : ""}`;
}
