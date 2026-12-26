import { useLayoutEffect, useRef, useState, type DragEvent } from "react";
import { observer } from "r-state-tree/react";
import { cn } from "../lib/utils";
import { BROWSER_FAVORITE_NAME_MAX_LENGTH } from "../../contracts/browser/browser-preferences";
import type { BrowserStore, PlacedFavorite } from "../stores/BrowserStore";
import { Avatar } from "./ui/avatar";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { IconSizeProvider } from "./ui/icon-size";
import { BrowserIcon, ChevronDownIcon } from "./ui/icons";
import { Input } from "./ui/input";
import { TooltipBubble, useTooltip } from "./ui/tooltip";

const favoriteKey = ({ scope, url }: PlacedFavorite) => `${scope ?? ""}\n${url}`;
const favoriteDragType = "application/x-cake-browser-favorite";

interface DropTarget {
  readonly key: string;
  readonly after: boolean;
}

/**
 * Favorites for all projects, then this project's. One row; the rest open below it in the bar,
 * which moves the native page down, because the page would cover a popover.
 */
export const BrowserFavoritesBar = observer(function BrowserFavoritesBar({
  browser,
}: {
  browser: BrowserStore;
}) {
  const favorites = browser.favorites;
  const listRef = useRef<HTMLUListElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [firstRowCount, setFirstRowCount] = useState(Number.POSITIVE_INFINITY);
  const [dragged, setDragged] = useState<PlacedFavorite>();
  const [drop, setDrop] = useState<DropTarget>();
  const renamed = browser.renaming;

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const items = [...list.children].filter((item) => item instanceof HTMLElement);
      const top = items[0]?.offsetTop ?? 0;
      const wrapped = items.findIndex((item) => item.offsetTop > top);
      setFirstRowCount(wrapped < 0 ? items.length : wrapped);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [favorites, renamed]);

  if (!favorites.length) return null;
  const hiddenCount = Math.max(0, favorites.length - firstRowCount);
  const showAll = expanded && hiddenCount > 0;

  const move = (target: PlacedFavorite, after: boolean) => {
    if (!dragged || favoriteKey(dragged) === favoriteKey(target)) return;
    const leavesBefore = dragged.scope === target.scope && dragged.index < target.index;
    const index = target.index + (after ? 1 : 0) - (leavesBefore ? 1 : 0);
    if (dragged.scope !== target.scope || index !== dragged.index)
      void browser.moveFavorite(dragged, target.scope, index);
  };

  return (
    <div className="flex shrink-0 items-start gap-1 border-b border-border/65 bg-background/95 px-2.5 py-1">
      <ul
        ref={listRef}
        aria-label="Favorites"
        className={cn(
          "relative flex min-w-0 flex-1 flex-wrap gap-0.5",
          showAll ? "max-h-40 overflow-y-auto" : "h-6 overflow-hidden",
        )}
      >
        {favorites.map((favorite, position) => {
          const key = favoriteKey(favorite);
          // On the item before it, so a project's favorites that wrap start flush with the row.
          const separated = favorite.scope === null && favorites[position + 1]?.scope != null;
          return (
            <li
              key={key}
              className={cn(
                "relative flex h-6 min-w-0 max-w-40 items-center",
                separated && "mr-2.5",
                !showAll && position >= firstRowCount && "invisible",
              )}
              onDragOver={(event) => {
                if (!dragged) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                const { left, width } = event.currentTarget.getBoundingClientRect();
                const after = event.clientX > left + width / 2;
                if (drop?.key !== key || drop.after !== after) setDrop({ key, after });
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (drop?.key === key) move(favorite, drop.after);
                setDrop(undefined);
              }}
            >
              {separated && (
                <span aria-hidden="true" className="absolute -right-1.5 h-3.5 w-px bg-border" />
              )}
              {browser.isRenaming(favorite) ? (
                <FavoriteNameInput browser={browser} favorite={favorite} />
              ) : (
                <FavoriteButton
                  browser={browser}
                  favorite={favorite}
                  onOpen={() => setExpanded(false)}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData(favoriteDragType, key);
                    setDragged(favorite);
                  }}
                  onDragEnd={() => {
                    setDragged(undefined);
                    setDrop(undefined);
                  }}
                />
              )}
              {drop?.key === key && dragged && favoriteKey(dragged) !== key && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute inset-y-0.5 w-0.5 rounded-full bg-accent",
                    drop.after ? "right-0" : "left-0",
                  )}
                />
              )}
            </li>
          );
        })}
      </ul>
      {/* Keeps its space while unused, so showing it cannot change what fits. */}
      <IconButton
        className={cn("size-6", hiddenCount === 0 && "invisible")}
        tooltipPlacement="above"
        tooltip={showAll ? "Show fewer favorites" : `Show ${hiddenCount} more favorites`}
        aria-expanded={showAll}
        onClick={() => setExpanded(!showAll)}
      >
        <span className={cn(showAll && "rotate-180")}>
          <ChevronDownIcon />
        </span>
      </IconButton>
    </div>
  );
});

const FavoriteButton = observer(function FavoriteButton({
  browser,
  favorite,
  onOpen,
  onDragStart,
  onDragEnd,
}: {
  browser: BrowserStore;
  favorite: PlacedFavorite;
  onOpen(): void;
  onDragStart(event: DragEvent): void;
  onDragEnd(): void;
}) {
  const { anchor, hide, show } = useTooltip();
  const project = favorite.scope === null ? undefined : browser.project;
  const list = project?.name ?? "All projects";
  const showMenu = (x: number, y: number) => {
    hide();
    void browser.showFavoriteMenu(favorite, x, y);
  };
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-6 min-w-0 gap-1.5 px-1.5 font-normal text-foreground/85"
        aria-label={`${favorite.name}, ${list}`}
        aria-current={favorite.url === browser.pageAddress ? "page" : undefined}
        aria-keyshortcuts="Shift+F10"
        draggable
        onDragStart={(event) => {
          hide();
          onDragStart(event);
        }}
        onDragEnd={onDragEnd}
        onClick={() => {
          onOpen();
          void browser.navigate(favorite.url);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          showMenu(event.clientX, event.clientY);
        }}
        onKeyDown={(event) => {
          if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
            event.preventDefault();
            const { left, bottom } = event.currentTarget.getBoundingClientRect();
            showMenu(left, bottom);
          }
        }}
        onMouseEnter={(event) => show(event.currentTarget)}
        onMouseLeave={hide}
        onMouseDown={hide}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget);
        }}
        onBlur={hide}
      >
        {project ? (
          <Avatar
            kind="project"
            seed={project.name}
            customIcon={project.settings.icon}
            className="size-3.5"
            aria-hidden="true"
          />
        ) : (
          <span className="shrink-0 text-muted-foreground">
            <IconSizeProvider size="inline">
              <BrowserIcon />
            </IconSizeProvider>
          </span>
        )}
        <span className="truncate">{favorite.name}</span>
      </Button>
      {anchor && (
        <TooltipBubble
          anchor={anchor}
          placement="above"
          label={
            <>
              <span className="block truncate">{favorite.name}</span>
              <span className="block truncate font-normal text-muted-foreground">
                {favorite.url}
              </span>
              <span className="block truncate font-normal text-muted-foreground">{list}</span>
            </>
          }
        />
      )}
    </>
  );
});

const FavoriteNameInput = observer(function FavoriteNameInput({
  browser,
  favorite,
}: {
  browser: BrowserStore;
  favorite: PlacedFavorite;
}) {
  return (
    <Input
      size="sm"
      className="h-6 w-36 px-1.5"
      aria-label={`Name for ${favorite.name}`}
      autoFocus
      maxLength={BROWSER_FAVORITE_NAME_MAX_LENGTH}
      defaultValue={favorite.name}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => void browser.finishRenaming(favorite, event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") void browser.finishRenaming(favorite, event.currentTarget.value);
        else if (event.key === "Escape") {
          event.stopPropagation();
          void browser.finishRenaming(favorite);
        }
      }}
    />
  );
});
