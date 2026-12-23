import { Option, Schema } from "effect";
import type { IntegrationSnapshot } from "../../integration-sdk";

const WebUrl = Schema.String.check(
  Schema.isMaxLength(2_048),
  // The URL parser quietly drops line breaks and repairs slashes. Cake shows, copies and opens
  // the same text, so anything that would need repair is refused instead.
  Schema.isPattern(/^https:\/\/[^\s\p{C}\\]+$/iu),
  Schema.makeFilter((value) => URL.canParse(value), { expected: "a valid URL" }),
);
const decode = Schema.decodeUnknownOption(WebUrl);

/** The session's web page exactly as the integration wrote it, or nothing if it can't be used. */
export const readSessionWebUrl = (value: IntegrationSnapshot["webUrl"]): string | undefined =>
  Option.getOrUndefined(decode(value));
