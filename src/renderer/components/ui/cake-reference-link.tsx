import { Children, isValidElement, useEffect, useState, type ReactNode } from "react";
import { isCakeHref } from "../../../contracts/conversations/cake-link";
import { resolveShortId } from "../../../contracts/project-sessions/session-reference";
import { cn } from "../../lib/utils";
import { Link, type LinkProps } from "./link";
import { modelReferenceColorClassName } from "./model-reference-chip";

export function linkLabelText(label: ReactNode): string {
  return Children.toArray(label)
    .map((child) =>
      isValidElement<{ children?: ReactNode }>(child)
        ? linkLabelText(child.props.children)
        : String(child),
    )
    .join("");
}

/** A rendered label has lost the Markdown marks that a title can still have. */
const comparable = (text: string) =>
  text
    .replace(/[\s`*_~\\]+/g, " ")
    .trim()
    .toLowerCase();

/** Whether a label only points at the item, by its kind, ID or address, and says nothing of its own. */
function isBareLabel(text: string, kind: string, id: string) {
  const label = text.trim();
  return (
    !label ||
    label.toLowerCase() === kind.toLowerCase() ||
    isCakeHref(label) ||
    resolveShortId(label, [id], kind).ok
  );
}

/** Around a pill that opens nothing yet. */
export const emptyPillClassName =
  "outline outline-1 -outline-offset-1 outline-dashed outline-accent/50 hover:bg-accent/12 focus-visible:outline-solid";

export const emptyTodoTooltip = (title: string | undefined, state: string | undefined) =>
  [title, state, "no messages yet"].filter(Boolean).join(", ");

/**
 * A Cake link in message text. The item's own title is a pill, so that it reads as a name. Other
 * words stay an ordinary link in the sentence, and the tooltip names the item.
 */
export function CakeReferenceLink({
  kind,
  itemId,
  title: knownTitle,
  fallback,
  state,
  empty = false,
  icon,
  lookupTitle,
  children,
  className,
  onMouseEnter,
  onFocus,
  ...props
}: Omit<LinkProps, "title" | "showIcon"> & {
  /** What the item is called when nothing else is known, such as "Session". */
  kind: string;
  itemId: string;
  title?: string;
  /** Names the item in a pill while its title is unknown. */
  fallback?: string;
  state?: string;
  /** Its conversation has no messages yet, so there is nothing to open. */
  empty?: boolean;
  icon: ReactNode;
  /** Must be stable. Reads the title of an item that this window has not loaded. */
  lookupTitle?(href: string, signal: AbortSignal): Promise<string | undefined>;
}) {
  const { href } = props;
  const [inspected, setInspected] = useState(false);
  const [found, setFound] = useState<{ href: string; title?: string }>();
  const text = linkLabelText(children);
  // An image is a label of its own, though it has no text.
  const hasElement = Children.toArray(children).some((child) => isValidElement(child));
  const bare = !(hasElement && !text.trim()) && isBareLabel(text, kind, itemId);
  const wanted = href && !knownTitle && (bare || inspected) ? href : undefined;
  useEffect(() => {
    if (!wanted || !lookupTitle) return;
    const controller = new AbortController();
    void lookupTitle(wanted, controller.signal).then(
      (title) => {
        if (!controller.signal.aborted) setFound({ href: wanted, title: title?.trim() });
      },
      // The link still works, and opening it reports what is wrong.
      () => undefined,
    );
    return () => controller.abort();
  }, [wanted, lookupTitle]);

  const title = knownTitle || (found?.href === href ? found?.title : undefined) || undefined;
  // Only a title known before the pointer arrived changes the look, or the text would jump.
  const named = bare || (knownTitle !== undefined && comparable(text) === comparable(knownTitle));
  const inspect = () => setInspected(true);
  return (
    <Link
      {...props}
      disabled={empty}
      title={
        empty
          ? emptyTodoTooltip(title, state)
          : named || (title && comparable(text) === comparable(title))
            ? ""
            : [title, state].filter(Boolean).join(", ")
      }
      className={cn(
        named && [
          modelReferenceColorClassName,
          // An inline box wraps with the sentence, and each line keeps its own rounded fill.
          "mx-0.5 rounded-[6px] box-decoration-clone px-1.5 py-[1px] text-xs font-medium no-underline hover:bg-accent/20",
          empty && emptyPillClassName,
        ],
        className,
      )}
      onMouseEnter={(event) => {
        inspect();
        onMouseEnter?.(event);
      }}
      onFocus={(event) => {
        inspect();
        onFocus?.(event);
      }}
    >
      {named ? (
        // The icon sits in the first line's padding. As an inline box of its own it could end up
        // alone at the end of a line. In a flex box it would put a line break into copied text.
        <span className="relative ps-4">
          <span className="absolute start-0 top-[0.22em] block leading-[0] text-muted-foreground *:inline-flex *:align-top">
            {icon}
          </span>
          {title ?? fallback ?? kind}
        </span>
      ) : (
        children
      )}
    </Link>
  );
}
