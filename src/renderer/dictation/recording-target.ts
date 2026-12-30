import type { ChatStore } from "../stores/ChatStore";

/** Where a recording's words go. It is fixed when the recording starts. */
export interface RecordingTarget {
  readonly id: string;
  /** Aborted when the text field no longer exists. */
  readonly signal: AbortSignal;
  /** The form that reads the field when it is submitted. */
  readonly form?: string;
  insert(text: string): void;
  /** Resolves to whether the message was accepted. */
  send?(): Promise<boolean>;
}

const appendDictated = (draft: string, text: string) =>
  !draft || /\s$/.test(draft) ? draft + text : `${draft} ${text}`;

export const chatRecordingTarget = (chat: ChatStore): RecordingTarget => ({
  id: chat.id,
  signal: chat.signal,
  insert: (text) => chat.setDraft(appendDictated(chat.draft, text)),
  send: async () =>
    (await chat.submit(chat.draft, { composer: "other", unselected: true })) !== false,
});
