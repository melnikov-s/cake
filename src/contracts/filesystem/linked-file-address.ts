import { Schema } from "effect";

/** Names one file that a link led to, for the Cake that resolved the link. */
export const LinkedFileToken = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

export const linkedFileScheme = "cake-file";
/** The same address on the network listener and under the desktop's scheme. */
export const linkedFilesPath = "/linked-files/";

export const linkedFileAddress = (base: string, token: string, download = false) =>
  `${base}${linkedFilesPath}${token}${download ? "?download" : ""}`;
