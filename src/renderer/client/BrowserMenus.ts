import { sessionReviewMenuItems } from "../../contracts/application/session-review";
import { sessionReference } from "../../contracts/project-sessions/session-reference";
import type { Client } from "./Client";
import { applyInputEdit, inputSelection } from "../lib/input-edit";
import { selectedText } from "../lib/selected-text";
import type { BrowserMenuStore, BrowserMenuItem } from "../stores/BrowserMenuStore";

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  // LAN HTTP is not a secure context, so navigator.clipboard may be unavailable.
  // Run the legacy selection command synchronously in the menu click's user gesture.
  const selected = window.getSelection();
  const ranges = selected
    ? Array.from({ length: selected.rangeCount }, (_, index) => selected.getRangeAt(index))
    : [];
  const source = document.createElement("span");
  source.className = "fixed left-0 top-0 whitespace-pre opacity-0 pointer-events-none";
  source.textContent = text;
  document.body.append(source);
  try {
    const range = document.createRange();
    range.selectNodeContents(source);
    selected?.removeAllRanges();
    selected?.addRange(range);
    if (!document.execCommand("copy"))
      throw new Error("The browser could not copy to the clipboard");
  } finally {
    selected?.removeAllRanges();
    for (const range of ranges) selected?.addRange(range);
    source.remove();
  }
}

export function browserMenus(
  store: BrowserMenuStore,
): Pick<
  Client["electron"],
  | "showTranscriptSelectionContextMenu"
  | "showComposerContextMenu"
  | "showSessionContextMenu"
  | "showProjectContextMenu"
> {
  const copy = (label: string, text: string): BrowserMenuItem => ({
    label,
    run: () => copyText(text),
  });
  return {
    showTranscriptSelectionContextMenu: async (input) => {
      const selection = selectedText();
      const action = await store.show("Selected text", [
        copy("Copy", selection),
        ...(input.canAnnotate ? [{ label: "Add annotation", action: "add-annotation" }] : []),
        ...(input.canChat ? [{ label: "Chat about this", action: "chat-about-selection" }] : []),
        {
          label: "Select all",
          run: () => {
            document.execCommand("selectAll");
          },
        },
      ]);
      return action === "add-annotation" || action === "chat-about-selection" ? action : undefined;
    },
    showComposerContextMenu: async (input, options) => {
      const field = options?.field;
      // The composer blurs while the menu is open, which can lose its selection.
      const selection = field && inputSelection(field);
      const replace = (text: string) => {
        if (!field || !selection) return;
        const cursor = selection.start + text.length;
        applyInputEdit(field, {
          value: field.value.slice(0, selection.start) + text + field.value.slice(selection.end),
          start: cursor,
          end: cursor,
          direction: "none",
        });
        field.focus();
      };
      const action = await store.show("Composer", [
        { ...copy("Copy", input.selection), disabled: !input.selection },
        {
          label: "Cut",
          disabled: !field || !input.selection || !navigator.clipboard?.writeText,
          run: async () => {
            await navigator.clipboard.writeText(input.selection);
            replace("");
          },
        },
        {
          label: "Paste",
          disabled: !field || !navigator.clipboard?.readText,
          run: async () => replace(await navigator.clipboard.readText()),
        },
        {
          label: "Insert model reference",
          action: "insert-model",
          disabled: !input.canInsertModel,
        },
        {
          label: "Insert session reference",
          action: "insert-session",
          disabled: !input.canInsertSession,
        },
        { label: "Move draft to session…", action: "move-draft", disabled: !input.canMoveDraft },
        {
          label: "Select all",
          run: () => {
            field?.focus();
            field?.setSelectionRange(0, field.value.length);
          },
        },
      ]);
      return action === "insert-model" || action === "insert-session" || action === "move-draft"
        ? action
        : undefined;
    },
    showSessionContextMenu: async (input) => {
      if (input.recent) {
        const action = await store.show("Session actions", [
          { label: "Remove from Recents", action: "remove-from-recents" },
        ]);
        return action === "remove-from-recents" ? { action } : undefined;
      }
      const copyId = copy("Copy Session ID", sessionReference(input.sessionId));
      if (input.historical) {
        await store.show("Session actions", [copyId]);
        return undefined;
      }
      const items: BrowserMenuItem[] = input.permanent
        ? [
            { label: "Mark as Read", action: "mark-read", disabled: input.unread !== true },
            { label: "Mark as Unread", action: "mark-unread", disabled: input.unread !== false },
            copyId,
          ]
        : input.resolved
          ? [
              { label: "Unresolve", action: "unresolve" },
              copyId,
              ...(!input.familyChild ? [{ label: "Delete", action: "delete" }] : []),
            ]
          : [
              ...(input.unread === false
                ? [{ label: "Mark as Unread", action: "mark-unread" }]
                : []),
              { label: "Rename", action: "rename" },
              copyId,
              ...(input.fastTrack === undefined
                ? []
                : [{ label: `Fast Track${input.fastTrack ? " ✓" : ""}`, action: "fast-track" }]),
              { label: "Resolve", action: "resolve" },
            ];
      if (!input.permanent)
        items.unshift(
          input.delegated
            ? { label: "Move to My sessions", action: "move-to-user" }
            : { label: "Move to Delegated", action: "move-to-delegated" },
        );
      if (input.canReview && !input.permanent && !input.resolved)
        items.unshift(...sessionReviewMenuItems);
      const action = await store.show("Session actions", items);
      return action === "rename" ||
        action === "mark-read" ||
        action === "mark-unread" ||
        action === "resolve" ||
        action === "unresolve" ||
        action === "delete" ||
        action === "move-to-user" ||
        action === "move-to-delegated" ||
        action === "review-branch" ||
        action === "fast-track"
        ? { action }
        : undefined;
    },
    showProjectContextMenu: async (input) => {
      const action = await store.show("Project actions", [
        ...(input.recent ? [{ label: "Remove from Recents", action: "remove-from-recents" }] : []),
        { label: "New Automation…", action: "new-automation" },
        ...(input.canAttachSession ? [{ label: "Attach Session…", action: "attach-session" }] : []),
        { label: "Project Settings…", action: "settings" },
        {
          label: `Sort Sessions: By Date${input.sessionSort === "date" ? " ✓" : ""}`,
          action: "sort-by-date",
        },
        {
          label: `Sort Sessions: By Label${input.sessionSort === "label" ? " ✓" : ""}`,
          action: "sort-by-label",
        },
        copy("Copy Project Path", input.path),
        {
          label: `Delete Resolved Worktrees (${input.resolvedWorktreeCount})`,
          action: "delete-resolved-worktrees",
          disabled: !input.resolvedWorktreeCount,
        },
        { label: "Remove Project…", action: "remove-project" },
      ]);
      return action === "new-automation" ||
        action === "attach-session" ||
        action === "settings" ||
        action === "sort-by-date" ||
        action === "sort-by-label" ||
        action === "delete-resolved-worktrees" ||
        action === "remove-project" ||
        action === "remove-from-recents"
        ? action
        : undefined;
    },
  };
}
