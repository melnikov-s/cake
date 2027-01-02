import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type Ref,
  type MouseEvent,
  type ClipboardEvent,
  type DragEvent,
} from "react";
import { useOptionalStore } from "r-state-tree/react";
import { DictationStore } from "../stores/DictationStore";
import { useInputEditHistory } from "../hooks/use-input-edit-history";
import { flushSync } from "react-dom";
import {
  isIntegrationSlashCommand,
  type FileSuggestion,
  type ConversationSnapshot,
} from "../../contracts/conversations/session-contract";
import { ComposerInput, messageFieldClassName } from "./ai-elements/composer";
import { NavItem } from "./ui/nav-item";

import { ComposerReferenceInput } from "./ui/composer-reference-input";
import {
  splitComposerReferences,
  type ComposerReferenceSegment,
} from "../../contracts/conversations/composer-references";
import { isTouchLayout } from "../lib/phone-layout";
import type { ComposerInputElement } from "../lib/composer-input-element";

type SlashCommand = ConversationSnapshot["commands"][number];

export type ComposerSubmitOrigin = "composer-enter" | "modified-enter";

export interface ComposerFocusHandle {
  /** Returns true only when the editable input was focused, rather than its Tab anchor. */
  requestFocus(): boolean;
  shouldParkFocus(): boolean;
  parkingAnchor(): HTMLDivElement | null;
}

interface SlashCommandComboboxProps extends Omit<
  ComponentProps<typeof ComposerInput>,
  | "onChange"
  | "onInput"
  | "onKeyDown"
  | "onSubmit"
  | "value"
  | "onContextMenu"
  | "onPaste"
  | "onDrop"
> {
  "data-dictation-submission-owner"?: string;
  "data-cake-hint-key"?: string;
  commands: ReadonlyArray<SlashCommand>;
  focusEnabled?: boolean;
  /** Asked once, when the input mounts: true keeps focus where the user has moved it. */
  leaveFocus?(): boolean;
  parkFocusWhileDictating?: boolean;
  /** Keep arrows navigating between conversations instead of editing an existing draft. */
  parkFocusOnDraft?: boolean;
  focusRequestRevision?: number;
  focusRequestIsExplicit?: boolean;
  focusRef?: Ref<ComposerFocusHandle>;
  value: string;
  /** Changes only when the draft is consumed or replaced by another editing target. */
  inputHistoryRevision?: number;
  suggestFiles?(prefix: string): Promise<ReadonlyArray<FileSuggestion>>;
  onValueChange(value: string): void;
  onSubmit(value?: string, origin?: ComposerSubmitOrigin): void | Promise<void>;
  onEscape?(): void;
  inputRef?(input: ComposerInputElement | null): void;
  onContextMenu?(event: MouseEvent<HTMLElement>): void;
  onPaste?(event: ClipboardEvent<HTMLElement>): void;
  onDrop?(event: DragEvent<HTMLElement>): void;
  onEditReference?(segment: ComposerReferenceSegment, anchor: HTMLElement): void;
  sessionReferenceNames?: ReadonlyMap<string, string>;
  sessionReferencePurposes?: ComponentProps<
    typeof ComposerReferenceInput
  >["sessionReferencePurposes"];
}

interface CommandQuery {
  end: number;
  prefix: string;
}

interface FileMention {
  start: number;
  end: number;
  token: string;
  prefix: string;
  key: string;
}

const pathDelimiters = new Set([" ", "\t", "\n", "'", "=", "\r"]);

function isTokenStart(text: string, index: number) {
  return index === 0 || pathDelimiters.has(text[index - 1] ?? "");
}

function findCommandQuery(text: string, cursor: number): CommandQuery | undefined {
  const match = /^\s*\/([^\s]*)$/.exec(text.slice(0, cursor));
  if (!match) return undefined;
  return { end: cursor, prefix: match[1]!.toLocaleLowerCase() };
}

function scoreCommandName(name: string, query: string): number | undefined {
  if (!query) return 0;

  const candidate = name.toLocaleLowerCase();
  if (candidate === query) return 0;
  if (candidate.startsWith(query)) return 100 + candidate.length - query.length;

  const substringIndex = candidate.indexOf(query);
  if (substringIndex >= 0) return 1_000 + substringIndex * 100 + candidate.length - query.length;

  let queryIndex = 0;
  let previousMatch = -1;
  let score = 10_000;
  for (let candidateIndex = 0; candidateIndex < candidate.length; candidateIndex += 1) {
    if (candidate[candidateIndex] !== query[queryIndex]) continue;
    score += previousMatch < 0 ? candidateIndex * 100 : (candidateIndex - previousMatch - 1) * 10;
    previousMatch = candidateIndex;
    queryIndex += 1;
    if (queryIndex === query.length) return score + candidate.length - query.length;
  }

  return undefined;
}

export function findFileMention(text: string, cursor: number): FileMention | undefined {
  const beforeCursor = text.slice(0, cursor);
  const lineStart = Math.max(beforeCursor.lastIndexOf("\n"), beforeCursor.lastIndexOf("\r")) + 1;
  const line = beforeCursor.slice(lineStart);
  let inQuotes = false;
  let quoteStart = -1;
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === '"') {
      inQuotes = !inQuotes;
      if (inQuotes) quoteStart = index;
    }
  }
  if (
    inQuotes &&
    quoteStart > 0 &&
    line[quoteStart - 1] === "@" &&
    isTokenStart(line, quoteStart - 1)
  ) {
    const start = lineStart + quoteStart - 1;
    const token = text.slice(start, cursor);
    return { start, end: cursor, token, prefix: token.slice(1), key: `${start}:${token}` };
  }

  let delimiter = -1;
  for (let index = line.length - 1; index >= 0; index -= 1) {
    if (pathDelimiters.has(line[index] ?? "") || line[index] === '"') {
      delimiter = index;
      break;
    }
  }
  const tokenStart = delimiter + 1;
  if (line[tokenStart] !== "@") return undefined;
  const start = lineStart + tokenStart;
  const token = text.slice(start, cursor);
  return { start, end: cursor, token, prefix: token.slice(1), key: `${start}:${token}` };
}

/** Text on the page. A selection inside a text field counts as collapsed here. */
const hasSelectedText = () => window.getSelection()?.isCollapsed === false;

export function SlashCommandCombobox({
  commands,
  focusEnabled = true,
  parkFocusWhileDictating = true,
  parkFocusOnDraft = false,
  focusRequestRevision,
  focusRequestIsExplicit = false,
  focusRef,
  autoFocus = false,
  leaveFocus,
  dictation: dictationEnabled = false,
  value,
  inputHistoryRevision = 0,
  suggestFiles,
  onValueChange,
  onSubmit,
  onEscape,
  inputRef: forwardedInputRef,
  onContextMenu,
  onPaste,
  onDrop,
  onEditReference,
  sessionReferenceNames,
  sessionReferencePurposes,
  ...inputProps
}: SlashCommandComboboxProps) {
  const inputRef = useRef<ComposerInputElement>(null);
  const referenceInputActive = useRef(false);
  if (
    onEditReference &&
    splitComposerReferences(value).some((part) => part.model || part.sessionId)
  )
    referenceInputActive.current = true;
  const focusAnchorRef = useRef<HTMLDivElement>(null);
  const dictation = useOptionalStore(DictationStore);
  const focusEnabledRef = useRef(focusEnabled);
  focusEnabledRef.current = focusEnabled;
  const initialFocus = useRef(autoFocus);
  const parkFocusRef = useRef(parkFocusWhileDictating);
  parkFocusRef.current = parkFocusWhileDictating;
  const parkOnDraftRef = useRef(parkFocusOnDraft);
  parkOnDraftRef.current = parkFocusOnDraft;
  // Every focus Cake gives the message box by itself goes through here. Call `input.focus()`
  // directly only when the user just acted on the message's text, such as completing a command.
  const focusAutomatically = useCallback(
    (explicit: boolean) => {
      const input = inputRef.current;
      if (!focusEnabledRef.current || !input?.isConnected) return false;
      // On a touch screen, focus opens the keyboard over the conversation. Leave that to a tap.
      if (isTouchLayout()) return document.activeElement === input;
      // Read current intent at execution time, including after async submit/animation frames.
      // Phase is deliberately irrelevant: enabled + unmuted can start listening on focus.
      // The live preference decides whether that should suppress convenience refocusing.
      // An explicit request, such as moving a draft here, chooses writing despite both.
      if (
        !explicit &&
        ((parkFocusRef.current && dictation?.suppressAutomaticRefocus) ||
          (parkOnDraftRef.current && input.value !== ""))
      ) {
        focusAnchorRef.current?.focus({ preventScroll: true });
        return false;
      }
      input.focus();
      return true;
    },
    [dictation],
  );
  const requestFocus = useCallback(() => focusAutomatically(false), [focusAutomatically]);
  useImperativeHandle(
    focusRef,
    () => ({
      requestFocus,
      shouldParkFocus: () =>
        focusEnabledRef.current &&
        parkFocusRef.current &&
        Boolean(dictation?.suppressAutomaticRefocus),
      parkingAnchor: () => focusAnchorRef.current,
    }),
    [requestFocus, dictation],
  );
  useLayoutEffect(() => {
    if (!initialFocus.current) return;
    initialFocus.current = false;
    if (!leaveFocus?.()) requestFocus();
  }, [requestFocus, leaveFocus]);
  const suggestFilesRef = useRef(suggestFiles);
  const lastFocusRequestRevision = useRef(focusRequestRevision);
  const requestRevision = useRef(0);
  const pendingCursor = useRef<number | undefined>(undefined);
  const listboxId = useId();
  const [inputValue, setInputValue] = useState(value);
  useInputEditHistory(inputRef, inputValue, value, inputHistoryRevision);
  const [cursor, setCursor] = useState(value.length);
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissedValue, setDismissedValue] = useState<string>();
  const [dismissedMention, setDismissedMention] = useState<string>();
  const [fileResults, setFileResults] = useState<{ key: string; items: FileSuggestion[] }>({
    key: "",
    items: [],
  });
  const draft = inputValue.trimStart();
  const commandQuery = useMemo(() => findCommandQuery(inputValue, cursor), [cursor, inputValue]);
  const filteredCommands = useMemo(() => {
    if (!commandQuery) return [];
    return commands
      .map((command, index) => ({
        command,
        index,
        score: scoreCommandName(command.name, commandQuery.prefix),
      }))
      .filter((result): result is typeof result & { score: number } => result.score !== undefined)
      .sort((left, right) => left.score - right.score || left.index - right.index)
      .map(({ command }) => command);
  }, [commands, commandQuery]);
  const commandOpen =
    Boolean(commandQuery) && filteredCommands.length > 0 && dismissedValue !== inputValue;
  const fileMention = useMemo(() => findFileMention(inputValue, cursor), [cursor, inputValue]);
  const fileOpen = Boolean(
    fileMention && fileResults.items.length > 0 && dismissedMention !== fileMention.key,
  );
  const menuKind = fileOpen ? "files" : commandOpen ? "commands" : undefined;
  const menuItems = menuKind === "files" ? fileResults.items : filteredCommands;
  const open = Boolean(menuKind);
  const selectedIndex = Math.min(activeIndex, Math.max(0, menuItems.length - 1));

  useEffect(() => {
    suggestFilesRef.current = suggestFiles;
  }, [suggestFiles]);

  useLayoutEffect(() => {
    // External reference insertion may replace the textarea with the token editor.
    // Its authoritative text must be in the DOM before focus/selection restoration.
    setInputValue(value);
  }, [value]);

  useEffect(() => {
    const previousRevision = lastFocusRequestRevision.current;
    lastFocusRequestRevision.current = focusRequestRevision;
    if (!focusEnabled || !focusRequestRevision || focusRequestRevision === previousRevision) return;
    const focusedAtRequest = document.activeElement;
    const frame = requestAnimationFrame(() => {
      // Closing a pane restores input focus, unless the user has already moved
      // to another control before this frame. A removed close button leaves body.
      if (document.activeElement === focusedAtRequest || document.activeElement === document.body) {
        focusAutomatically(focusRequestIsExplicit);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [focusEnabled, focusRequestRevision, focusRequestIsExplicit, focusAutomatically]);

  useLayoutEffect(() => {
    if (pendingCursor.current === undefined) return;
    inputRef.current?.setSelectionRange(pendingCursor.current, pendingCursor.current);
    pendingCursor.current = undefined;
  }, [inputValue]);

  useEffect(() => {
    const revision = ++requestRevision.current;
    if (!fileMention || !suggestFilesRef.current) {
      setFileResults({ key: "", items: [] });
      return;
    }
    if (dismissedMention === fileMention.key) return;
    const timer = window.setTimeout(() => {
      void suggestFilesRef.current!(fileMention.prefix)
        .then((items) => {
          if (revision === requestRevision.current)
            setFileResults({ key: fileMention.key, items: [...items] });
        })
        .catch(() => {
          if (revision === requestRevision.current)
            setFileResults({ key: fileMention.key, items: [] });
        });
    }, 20);
    return () => window.clearTimeout(timer);
  }, [dismissedMention, fileMention?.key, fileMention?.prefix]);

  useEffect(() => {
    if (!open) return;
    document
      .getElementById(`${listboxId}-option-${selectedIndex}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [listboxId, open, selectedIndex]);

  const commitValue = (nextValue: string) => {
    setInputValue(nextValue);
    onValueChange(nextValue);
  };

  const completeCommand = (command: SlashCommand, includeTrailingSpace: boolean) => {
    if (!commandQuery) return;
    const afterQuery = inputValue.slice(commandQuery.end);
    const separator = afterQuery.length > 0 && !/^\s/.test(afterQuery) ? " " : "";
    const trailingSpace = afterQuery.length === 0 && includeTrailingSpace ? " " : "";
    const nextValue = `/${command.name}${separator}${trailingSpace}${afterQuery}`;
    const nextCursor = command.name.length + 1 + separator.length + trailingSpace.length;
    pendingCursor.current = nextCursor;
    setCursor(nextCursor);
    commitValue(nextValue);
    // Completing a slash command is an explicit writing action, even with dictation.
    // Keep convenience autofocus parked, but let the user continue entering arguments.
    // Execution may open another composer; only completion keeps writing here.
    if (includeTrailingSpace)
      requestAnimationFrame(() => {
        if (focusEnabledRef.current) inputRef.current?.focus();
      });
    return nextValue;
  };

  const chooseCommand = (command: SlashCommand) => {
    completeCommand(command, true);
  };

  const restoreFocusAfterSubmit = async (submittedValue: string, origin: ComposerSubmitOrigin) => {
    const focusAtSubmit = document.activeElement;
    const selectingAtSubmit = hasSelectedText();
    try {
      await onSubmit(submittedValue, origin);
    } finally {
      // A deferred dictation send must not take focus back after the user moves on.
      const movedOn =
        document.activeElement !== focusAtSubmit &&
        (dictation?.suppressAutomaticRefocus ||
          // Application commands can open another chat's composer.
          document.activeElement?.matches('[role="combobox"]'));
      // Empty Enter is not a send and must not interrupt ongoing dictation.
      // A failed or cancelled dictation send leaves this draft in place for editing.
      const stillEditing =
        document.activeElement === inputRef.current &&
        (dictation?.capturing || dictation?.phase === "error");
      if (
        !movedOn &&
        !stillEditing &&
        (submittedValue?.trim() || document.activeElement !== inputRef.current)
      )
        requestAnimationFrame(() => {
          if (dictation?.suppressAutomaticRefocus && document.activeElement !== focusAtSubmit)
            return;
          // Focus in a text field clears the selection the user made in the meantime.
          if (!selectingAtSubmit && hasSelectedText()) return;
          requestFocus();
        });
    }
  };

  const executeCommand = (command: SlashCommand) => {
    const commandValue = completeCommand(command, false);
    if (commandValue !== undefined) void onSubmit(commandValue);
  };

  const chooseFile = (item: FileSuggestion) => {
    if (!fileMention) return;
    const isDirectory = item.label.endsWith("/");
    const suffix = isDirectory ? "" : " ";
    let afterCursor = inputValue.slice(fileMention.end);
    if (
      fileMention.token.startsWith('@"') &&
      item.value.endsWith('"') &&
      afterCursor.startsWith('"')
    )
      afterCursor = afterCursor.slice(1);
    const nextValue = `${inputValue.slice(0, fileMention.start)}${item.value}${suffix}${afterCursor}`;
    const trailingQuoteOffset = isDirectory && item.value.endsWith('"') ? 1 : 0;
    const nextCursor = fileMention.start + item.value.length + suffix.length - trailingQuoteOffset;
    pendingCursor.current = nextCursor;
    setCursor(nextCursor);
    setActiveIndex(0);
    setDismissedMention(undefined);
    commitValue(nextValue);
    requestAnimationFrame(requestFocus);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (open && event.key === "ArrowDown") {
      event.preventDefault();
      flushSync(() => setActiveIndex((index) => (index + 1) % menuItems.length));
    } else if (open && event.key === "ArrowUp") {
      event.preventDefault();
      flushSync(() => setActiveIndex((index) => (index - 1 + menuItems.length) % menuItems.length));
    } else if (
      menuKind === "files" &&
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      chooseFile(fileResults.items[selectedIndex]!);
    } else if (
      menuKind === "commands" &&
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      const command = filteredCommands[selectedIndex]!;
      if (command.source === "skill") chooseCommand(command);
      else executeCommand(command);
    } else if (
      menuKind === "commands" &&
      (event.key === "ArrowLeft" ||
        event.key === "ArrowRight" ||
        (event.key === "Tab" &&
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          !event.nativeEvent.isComposing &&
          event.keyCode !== 229))
    ) {
      event.preventDefault();
      chooseCommand(filteredCommands[selectedIndex]!);
    } else if (open && event.key === "Escape") {
      event.preventDefault();
      if (menuKind === "files") setDismissedMention(fileMention?.key);
      else setDismissedValue(inputValue);
    } else if (event.key === "Escape" && onEscape) {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
    } else if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      if (!event.repeat)
        void restoreFocusAfterSubmit(
          inputValue,
          event.altKey || event.ctrlKey || event.metaKey ? "modified-enter" : "composer-enter",
        );
    }
  };

  return (
    <>
      {open && (
        <div
          className="absolute bottom-[calc(100%+8px)] inset-x-0 z-50 flex max-h-72 flex-col gap-0.5 overflow-y-auto rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-2xl"
          id={listboxId}
          role="listbox"
          aria-label={menuKind === "files" ? "Project files" : "Slash commands"}
        >
          {menuKind === "files"
            ? fileResults.items.map((item, index) => (
                <NavItem
                  id={`${listboxId}-option-${index}`}
                  key={`${item.value}:${index}`}
                  active={index === selectedIndex}
                  role="option"
                  aria-selected={index === selectedIndex}
                  // Not enter: a menu opening under a resting pointer must keep its first choice.
                  onMouseMove={() => setActiveIndex(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => chooseFile(item)}
                  icon={
                    <code className="font-mono text-xs font-semibold text-accent whitespace-nowrap">
                      {item.label}
                    </code>
                  }
                  label={item.description ?? item.value.replace(/^@/, "")}
                  description={item.label.endsWith("/") ? "Folder" : "File"}
                />
              ))
            : filteredCommands.map((command, index) => (
                <NavItem
                  id={`${listboxId}-option-${index}`}
                  key={`${command.source}:${command.name}`}
                  active={index === selectedIndex}
                  role="option"
                  aria-selected={index === selectedIndex}
                  onMouseMove={() => setActiveIndex(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => chooseCommand(command)}
                  icon={
                    <code className="font-mono text-xs font-semibold text-accent whitespace-nowrap">
                      /{command.name}
                      {command.argumentHint ? ` ${command.argumentHint}` : ""}
                    </code>
                  }
                  label={command.description ?? command.name}
                  description={
                    command.source === "builtin" || isIntegrationSlashCommand(command)
                      ? command.sourceInfo.source
                      : `${command.source}, ${command.sourceInfo.scope}`
                  }
                />
              ))}
        </div>
      )}
      {onEditReference && referenceInputActive.current ? (
        <div
          ref={focusAnchorRef}
          tabIndex={-1}
          role="group"
          aria-label="Press Tab to write"
          className="relative grid w-full min-w-0 outline-none"
        >
          <ComposerReferenceInput
            className={messageFieldClassName}
            aria-label={inputProps["aria-label"]}
            aria-busy={inputProps["aria-busy"]}
            aria-autocomplete="list"
            data-cake-hint-key={inputProps["data-cake-hint-key"]}
            data-composer-tab-completion={menuKind === "commands" ? "true" : undefined}
            spellCheck={!draft.startsWith("/")}
            autoCorrect="off"
            onCursorChange={setCursor}
            aria-expanded={open}
            aria-controls={open ? listboxId : undefined}
            aria-activedescendant={open ? `${listboxId}-option-${selectedIndex}` : undefined}
            data-dictation-submission-owner={inputProps["data-dictation-submission-owner"]}
            placeholder={inputProps.placeholder}
            dictation={dictationEnabled && menuKind !== "commands"}
            dictationSubmit={inputProps.dictationSubmit}
            recognitionOnly={inputProps.recognitionOnly}
            value={inputValue}
            inputRef={(node) => {
              inputRef.current = node;
              forwardedInputRef?.(node);
            }}
            onValueChange={(next, position) => {
              commitValue(next);
              setCursor(position);
              setActiveIndex(0);
              setDismissedValue(undefined);
              setDismissedMention(undefined);
            }}
            onKeyDown={onKeyDown}
            onContextMenu={onContextMenu}
            onPaste={onPaste}
            onDrop={onDrop}
            onEditReference={onEditReference}
            sessionReferenceNames={sessionReferenceNames}
            sessionReferencePurposes={sessionReferencePurposes}
          />
        </div>
      ) : (
        <ComposerInput
          {...inputProps}
          className={messageFieldClassName}
          // Use actual visibility, not a slash prefix: Escape and completion restore dictation.
          dictation={dictationEnabled && menuKind !== "commands"}
          focusAnchorRef={focusAnchorRef}
          ref={(node) => {
            inputRef.current = node;
            forwardedInputRef?.(node);
          }}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          data-composer-tab-completion={menuKind === "commands" ? "true" : undefined}
          aria-controls={open ? listboxId : undefined}
          aria-activedescendant={open ? `${listboxId}-option-${selectedIndex}` : undefined}
          spellCheck={!draft.startsWith("/")}
          autoCorrect="off"
          value={inputValue}
          onChange={(event) => {
            const nextValue = event.currentTarget.value;
            commitValue(nextValue);
            setActiveIndex(0);
            setDismissedValue(undefined);
            setDismissedMention(undefined);
            setCursor(event.currentTarget.selectionStart ?? nextValue.length);
          }}
          onSelect={(event) => {
            setCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
          }}
          onContextMenu={onContextMenu}
          onPaste={onPaste}
          onDrop={onDrop}
          onKeyDown={onKeyDown}
        />
      )}
    </>
  );
}
