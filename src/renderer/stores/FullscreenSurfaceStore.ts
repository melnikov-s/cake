import { observable, Store } from "r-state-tree";
import { surfaceContains } from "../lib/frame-in-place";
import { fullscreenEscapeOverlay, fullscreenFrameEscapeEvent } from "../lib/fullscreen-escape";
import { isIn, movesSideways, pageIsZoomed, type SwipeDirection } from "../lib/swipe";

/** What the arrow keys already do something in. */
const arrowKeyOwners =
  "input, textarea, select, audio, video, iframe, [contenteditable=true], [role=slider], [role=separator], [role=tab], [role=menu], [role=listbox], [role=radiogroup], [role=tree], [role=grid], aside";

interface OpenSurface {
  readonly element: HTMLElement;
  close(): void;
  /** Goes to another file. True when there was somewhere to go. */
  step?(direction: SwipeDirection): boolean;
}

interface FullscreenSurfaceStoreProps {
  setOpen?(surfaceId: string, open: boolean): Promise<void>;
}

/** Owns fullscreen close requests and, when present, informs native surface controls. */
export class FullscreenSurfaceStore extends Store<FullscreenSurfaceStoreProps> {
  private readonly surfaces = observable(new Map<string, OpenSurface>());
  private listening = false;
  private claimedEscape = false;
  private previousOverflow = "";

  get hasOpenSurface() {
    return this.surfaces.size > 0;
  }

  open(surfaceId: string, element: HTMLElement, close: () => void, step?: OpenSurface["step"]) {
    if (!this.hasOpenSurface) {
      this.previousOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    const surface: OpenSurface = { element, close, step };
    this.surfaces.set(surfaceId, surface);
    if (!this.listening) {
      this.listening = true;
      const options = { capture: true, signal: this.signal };
      window.addEventListener("keydown", this.onKeyDown, options);
      window.addEventListener(fullscreenFrameEscapeEvent, this.onFrameEscape, options);
    }
    void this.props.setOpen?.(surfaceId, true).catch(() => undefined);

    return () => {
      if (this.surfaces.get(surfaceId)?.close !== close) return;
      this.surfaces.delete(surfaceId);
      if (!this.hasOpenSurface) document.body.style.overflow = this.previousOverflow;
      void this.props.setOpen?.(surfaceId, false).catch(() => undefined);
    };
  }

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowLeft") this.stepOnArrow(event, "previous");
    if (event.key === "ArrowRight") this.stepOnArrow(event, "next");
    if (event.key !== "Escape") return;
    if (!event.repeat) this.claimedEscape = false;
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;

    // A held key cannot dismiss the next layer or reach the restored opener.
    if (event.repeat && this.claimedEscape) {
      this.consumeEscape(event);
      return;
    }
    if (!event.repeat) this.dismissOnEscape(event);
  };

  private stepOnArrow(event: KeyboardEvent, direction: SwipeDirection) {
    const surface = [...this.surfaces.values()].at(-1);
    if (
      !surface?.step ||
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      // A video that fills the screen. The whole browser app can fill it too.
      (document.fullscreenElement && !document.fullscreenElement.contains(surface.element)) ||
      document.querySelector("dialog[open]") ||
      fullscreenEscapeOverlay(document) ||
      // The arrow keys move around in an enlarged page.
      pageIsZoomed()
    )
      return;
    const { target } = event;
    if (target instanceof Element && target !== document.body) {
      if (!surface.element.contains(target)) return;
      if (isIn(target, arrowKeyOwners, surface.element) || movesSideways(target, surface.element))
        return;
    }
    if (!surface.step(direction)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  private readonly onFrameEscape = (event: Event) => {
    // A cooperating frame may dismiss only its own active viewer.
    const surface = [...this.surfaces.values()].at(-1);
    if (
      !(event.target instanceof HTMLIFrameElement) ||
      document.activeElement !== event.target ||
      !surface ||
      !surfaceContains(surface.element, event.target)
    )
      return;
    this.dismissOnEscape(event);
  };

  private consumeEscape(event: Event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    this.claimedEscape = true;
  }

  private dismissOnEscape(event: Event) {
    const surface = [...this.surfaces.values()].at(-1);
    if (!surface || document.fullscreenElement || document.querySelector("dialog[open]")) return;

    const overlay = fullscreenEscapeOverlay(document);
    if (overlay) {
      this.consumeEscape(event);
      overlay.dismiss();
      return;
    }

    const target = event.target;
    if (target instanceof Element) {
      // Inline suggestions and feature-owned dialogs handle Escape themselves.
      const control = target.closest('[aria-expanded="true"][aria-controls]');
      const popup = document.getElementById(control?.getAttribute("aria-controls") ?? "");
      if (popup?.matches('[role="listbox"]')) return;
      const dialog = target.closest('[role="dialog"], [role="alertdialog"], [role="menu"]');
      if (dialog && dialog !== surface.element && !surface.element.contains(dialog)) {
        if (![...this.surfaces.values()].some(({ element }) => element === dialog)) return;
      }
    }

    // Retain the guard for non-shared overlays covering the viewer itself (not
    // the browser window center, which can be outside a constrained viewport).
    const { left, top, width, height } = surface.element.getBoundingClientRect();
    const hit = document.elementFromPoint?.(left + width / 2, top + height / 2);
    if (hit && !surfaceContains(surface.element, hit)) return;

    // Claim Escape before it can reach an input (e.g. stop a running response)
    // or bubble through the viewer's React portal into the underlying chat.
    this.consumeEscape(event);
    surface.close();
  }

  /** Dismiss every Cake fullscreen layer, including nested previews, after capture handoff. */
  closeAll() {
    for (const { close } of [...this.surfaces.values()].reverse()) close();
  }

  requestClose(surfaceId: string) {
    this.surfaces.get(surfaceId)?.close();
  }
}
