import { isCakeOperationReference } from "../../contracts/agent/cake-operation-names";
import { isCakeHref, parseCakeLink } from "../../contracts/conversations/cake-link";
import {
  bareSourceReference,
  localPathFromFileUrl,
  nonPathHref,
  parseSourceLocation,
} from "../../utils/source-location";
import { markdownSegments } from "./markdown-segments";

export const workspacePathPrefix = "/__cake_workspace__/";
export const cakeLinkPathPrefix = "/__cake_link__/";
export const modelReferencePathPrefix = "/__cake_model_reference__/";
const bareArtifactReference =
  /(^|[\s(])(cake:\/\/artifact\/[A-Za-z0-9][A-Za-z0-9._:-]*(?:@r[1-9][0-9]*)?)(?=$|[\s),.;!?])/g;

export function cakeLinkFromHref(href: string) {
  if (!href.startsWith(cakeLinkPathPrefix)) return parseCakeLink(href);
  try {
    return parseCakeLink(decodeURIComponent(href.slice(cakeLinkPathPrefix.length)));
  } catch {
    return undefined;
  }
}

export function artifactReferenceFromHref(href: string) {
  const link = cakeLinkFromHref(href);
  return link?.type === "artifact" ? link.reference : undefined;
}

function sourceHref(reference: string) {
  // Keep dot segments and fragments opaque until our click handler sees the originating path.
  return `${workspacePathPrefix}${encodeURIComponent(reference)}`;
}

export function sourceReferenceFromHref(href: string) {
  if (!href.startsWith(workspacePathPrefix)) return href.startsWith("./") ? href.slice(2) : href;
  try {
    return decodeURIComponent(href.slice(workspacePathPrefix.length));
  } catch {
    return undefined;
  }
}

export function workspaceImagePathFromSrc(src: string) {
  const reference = sourceReferenceFromHref(src);
  if (!reference) return undefined;
  if (nonPathHref.test(reference)) return undefined;
  const location = parseSourceLocation(reference);
  return location && !location.range && !location.ranges && !location.view
    ? location.path
    : undefined;
}

/** Makes bare Cake references and workspace source references parseable and clickable. */
export function prepareMarkdownLinks(
  markdown: string,
  sourceLinks: boolean,
  workspaceImages: boolean,
) {
  return markdownSegments(markdown)
    .map(({ kind, source: segment }) => {
      if (kind === "code") return segment;
      if (kind === "link") {
        return segment.replace(
          /\]\(([^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)$/,
          (match, target: string) => {
            if (target.startsWith(modelReferencePathPrefix)) return match;
            if (isCakeHref(target)) return match;
            // Streamdown blocks bare relative image URLs before our renderer sees
            // them. Rewrite local paths, including file: URLs for images, so
            // Cake's image reader can load them from anywhere on this host.
            const image = workspaceImages && segment.startsWith("![");
            const path = image ? localPathFromFileUrl(target) : target;
            return (sourceLinks || image) && path && parseSourceLocation(path)
              ? `](${sourceHref(path)})`
              : match;
          },
        );
      }
      const withArtifacts = segment.replace(
        bareArtifactReference,
        (_match, prefix: string, reference: string) => `${prefix}[${reference}](${reference})`,
      );
      if (!sourceLinks) return withArtifacts;
      return withArtifacts.replace(
        bareSourceReference,
        (match, prefix: string, reference: string) =>
          // Command names are prose, not workspace files. Explicit paths and links stay links.
          !isCakeOperationReference(reference) && parseSourceLocation(reference)
            ? `${prefix}[${reference}](${sourceHref(reference)})`
            : match,
      );
    })
    .join("");
}
