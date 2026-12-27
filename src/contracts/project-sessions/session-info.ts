/** Shared by both catalogs that offer sessions.info. */
export const sessionInfoGuidance = [
  "Metadata only, not transcript, first input or report content: sessions.read reads the conversation.",
  "transcriptFile is the integration's own file, for Bash searches; it is absent if there is no local one. Its format belongs to the integration, and it can hold only part of a chat: after a tool prune, a Claude session goes on in a new file, and this is the current one.",
];
export const sessionInfoResult =
  "Title, identity, integration, nativeId (the session's ID there, unless it is the sessionId or in the transcriptFile name), transcriptFile, workspace, effective lifecycle (active, draft or resolved), context tokens and separate execution outcome/activity. sessions.list shows cache state. A permanent chat also has currentSessionId.";
