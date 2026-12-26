import { parseCakeLink } from "../../contracts/conversations/cake-link";
import type { useMarkdownLinkActions } from "../components/ai-elements/markdown";
import { openCakeLink } from "./open-cake-link";

/** Reuse the hosting conversation/window's navigation, never the frame's location. */
export function openWidgetLink(
  url: string,
  actions: NonNullable<ReturnType<typeof useMarkdownLinkActions>>,
) {
  const link = parseCakeLink(url);
  if (link) openCakeLink(link, actions);
  else actions.openExternalUrl(url);
}
