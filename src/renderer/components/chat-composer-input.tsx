import { useImperativeHandle, useState, useRef, type DragEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { StoreProvider, useOptionalStore } from "r-state-tree/react";
import { CaptureDestinationPicker } from "./capture-destination-picker";
import { DictationStore } from "../stores/DictationStore";
import { RootStore } from "../stores/RootStore";
import { useChatPickerShortcuts } from "../hooks/use-chat-picker-shortcuts";
import { ModelPicker } from "./model-picker";
import { ModelIntegrationFilter } from "./model-integration-filter";
import {
  modelPresetConfiguration,
  type ModelReferenceSelection,
} from "../../contracts/model-presets/cake-model-selection";
import { serializeModelReference } from "../../contracts/model-presets/model-reference";
import {
  placeReference,
  serializeSessionReference,
} from "../../contracts/conversations/composer-references";
import type { ComposerInputElement } from "../lib/composer-input-element";
import { offsetAtPoint } from "../lib/composer-text-offset";
import { applyInputEdit } from "../lib/input-edit";
import { droppedSessionReference } from "../lib/session-drag";
import { observer } from "r-state-tree/react";
import {
  SlashCommandCombobox,
  type ComposerFocusHandle,
  type ComposerSubmitOrigin,
} from "@/components/slash-command-combobox";
import type { ChatStore } from "../stores/ChatStore";
import { isLargePaste } from "../../contracts/conversations/task-input";

export type ComposerMenuHandle = (x: number, y: number) => void;

interface ComposerSelection {
  draft: string;
  start: number;
  end: number;
  text: string;
}

/** Draft-bound composer input, isolated so typing does not render the surrounding chat. */
export const ChatComposerInput = observer(function ChatComposerInput({
  store,
  inputRef,
  focusRef,
  menuRef,
  focusEnabled,
  leaveFocus,
  parkFocusWhileDictating,
  onSubmit,
}: {
  store: ChatStore;
  inputRef: RefObject<ComposerInputElement | null>;
  focusRef: RefObject<ComposerFocusHandle | null>;
  /** Opens the composer's context menu from a control outside the input. */
  menuRef: RefObject<ComposerMenuHandle | null>;
  focusEnabled: boolean;
  /** Asked once, when the input mounts: true keeps focus where the user has moved it. */
  leaveFocus?(): boolean;
  parkFocusWhileDictating: boolean;
  onSubmit(value: string, origin?: ComposerSubmitOrigin | "voice"): Promise<void>;
}) {
  const [reference, setReference] = useState<
    ComposerSelection & {
      kind?: "session" | "move";
      model?: ModelReferenceSelection;
      editing?: boolean;
      preview?: boolean;
      pointerActivated?: boolean;
      restoreFocus?(): void;
    }
  >();
  const referenceAnchor = useRef<HTMLElement | null>(null);
  const dictation = useOptionalStore(DictationStore);
  const [referenceInteraction, setReferenceInteraction] = useState(false);
  const restoreWritingFocus = useRef(true);
  const suspendReferenceDictation = () => {
    // Opt out before opening the native menu: ordinary blur deliberately keeps capturing.
    restoreWritingFocus.current = !dictation?.enabled || dictation.muted || dictation.capturing;
    flushSync(() => setReferenceInteraction(true));
    inputRef.current?.blur();
  };
  const configuration = store.configuration;
  const references = configuration?.references;
  const sessionPicker = store.sessionReferencePicker;
  const sessionReferenceNames = store.sessionReferenceNames;
  const openReference = (
    selection: ComposerSelection,
    anchor: HTMLElement,
    model?: ModelReferenceSelection,
  ) => {
    referenceAnchor.current = anchor;
    setReference({ ...selection, model });
    references?.open(model);
  };
  const root = useOptionalStore(RootStore);
  const steppedRecent = root?.appShellStore.steppedRecent;
  const sessionSearch = root?.sidebarStore.sessionSearchStore;
  useChatPickerShortcuts(
    inputRef,
    focusEnabled && Boolean(sessionSearch),
    (symbol, input, origin) => {
      if (referenceInteraction || reference || sessionSearch?.open) return;
      if (symbol === "$") {
        if (!sessionSearch) return;
        sessionSearch.show("preview");
        return {
          activate: () => sessionSearch.activatePreview(),
          dismiss: () => sessionSearch.dismissPreview(),
        };
      }
      if (!references) return;
      referenceAnchor.current = input;
      setReference({ draft: store.draft, start: 0, end: 0, text: "", preview: true });
      references.open();
      return {
        activate: (selection, via) => {
          restoreWritingFocus.current =
            !dictation?.enabled || dictation.muted || dictation.capturing;
          setReferenceInteraction(true);
          setReference({
            draft: selection.value,
            start: selection.start,
            end: selection.start,
            text: "",
            pointerActivated: via === "pointer",
            restoreFocus: () => {
              if (!input.isConnected) return;
              const target = origin === document.body ? input : origin;
              if (!target.isConnected) return;
              target.focus({ preventScroll: true });
              if (target !== input || input.value !== selection.value) return;
              input.setSelectionRange(selection.start, selection.end, selection.direction);
            },
          });
        },
        dismiss: () => setReference((current) => (current?.preview ? undefined : current)),
      };
    },
  );
  const insertReference = (token: string) => {
    if (!reference || store.draft !== reference.draft) {
      setReference(undefined);
      setReferenceInteraction(false);
      return;
    }
    const after = reference.draft.slice(reference.end);
    // New session mentions leave a writing position outside the atomic token.
    // Reuse an existing space, and leave edits of existing chips byte-for-byte.
    const sessionInsertion = reference.kind === "session" && !reference.editing;
    const separator = sessionInsertion && !after.startsWith(" ") ? " " : "";
    const spaceAfter = sessionInsertion || (reference.kind === "session" && after.startsWith(" "));
    const cursor = reference.start + token.length + (spaceAfter ? 1 : 0);
    // Commit the textarea-to-token-editor swap, including its controlled value,
    // before the focus frame can clamp the caret against the old draft's length.
    flushSync(() => {
      store.setDraft(reference.draft.slice(0, reference.start) + token + separator + after);
      setReference(undefined);
    });
    requestAnimationFrame(() => {
      // Focus while still opted out, then let normal focus eligibility re-register the field.
      // A manually stopped user must not be re-armed by the textarea-to-chip-input swap.
      if (restoreWritingFocus.current) {
        inputRef.current?.focus();
        inputRef.current?.setSelectionRange(cursor, cursor);
      } else focusRef.current?.parkingAnchor()?.focus({ preventScroll: true });
      setReferenceInteraction(false);
    });
  };
  const dropSession = (event: DragEvent<HTMLElement>) => {
    const input = inputRef.current;
    const token = sessionPicker && droppedSessionReference(event);
    if (!input || !token) return;
    const offset = offsetAtPoint(input, event.nativeEvent);
    // The browser then inserts the same text itself, where it showed the drop caret.
    if (offset === undefined) return;
    event.preventDefault();
    const { value, cursor } = placeReference(input.value, offset, token);
    // The first reference replaces the textarea with the token editor.
    flushSync(() =>
      applyInputEdit(input, { value, start: cursor, end: cursor, direction: "none" }),
    );
    inputRef.current?.focus();
    inputRef.current?.setSelectionRange(cursor, cursor);
  };
  const openMenu = (x: number, y: number) => {
    const input = inputRef.current;
    if (!input) return;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const selection = {
      draft: input.value,
      start,
      end,
      text: input.value.slice(start, end),
    };
    suspendReferenceDictation();
    let menuOpen = true;
    // Chromium's right-click handling refocuses the editable after this handler (for
    // example to select the word under the pointer). Keep it blurred while the menu is open.
    setTimeout(() => {
      if (menuOpen) inputRef.current?.blur();
    });
    void store
      .showComposerContextMenu(selection.text, x, y, input)
      .finally(() => {
        menuOpen = false;
      })
      .then((action) => {
        if (action === "insert-model") openReference(selection, input);
        else if (action === "insert-session" || action === "move-draft") {
          referenceAnchor.current = input;
          setReference({ ...selection, kind: action === "move-draft" ? "move" : "session" });
        } else setReferenceInteraction(false);
      })
      .catch(() => setReferenceInteraction(false));
  };
  useImperativeHandle(menuRef, () => openMenu);
  const conversation = store.conversationMode;
  const voiceOwnsInput =
    conversation &&
    conversation.workflow.sessionId === conversation.target.sessionId &&
    (conversation.workflow.phase === "active" || conversation.workflow.phase === "preparing");
  return (
    <>
      {reference?.kind === "session" && store.sessionReferencePicker && (
        <StoreProvider store={store.sessionReferencePicker}>
          <CaptureDestinationPicker
            disabled={false}
            ariaLabel="Session reference"
            anchorRef={referenceAnchor}
            open
            onOpenChange={(open) => {
              if (!open) {
                setReference(undefined);
                setReferenceInteraction(false);
              }
            }}
            onSelect={(destination) =>
              insertReference(serializeSessionReference(destination.sessionId))
            }
          />
        </StoreProvider>
      )}
      {reference?.kind === "move" && store.draftMovePicker && (
        <StoreProvider store={store.draftMovePicker}>
          <CaptureDestinationPicker
            disabled={false}
            ariaLabel="Move draft to session"
            anchorRef={referenceAnchor}
            open
            onOpenChange={(open) => {
              if (!open) {
                setReference(undefined);
                setReferenceInteraction(false);
              }
            }}
            onSelect={(destination) => {
              setReference(undefined);
              setReferenceInteraction(false);
              void store.moveDraft(destination);
            }}
            onCreateSession={(projectPath) => {
              setReference(undefined);
              setReferenceInteraction(false);
              void store.moveDraftToNewSession(projectPath);
            }}
          />
        </StoreProvider>
      )}
      {reference && !reference.kind && configuration && references && (
        <ModelPicker
          anchorRef={referenceAnchor}
          open
          preview={reference.preview}
          focusOnOpen={!reference.pointerActivated}
          restoreFocus={reference.restoreFocus}
          onOpenChange={(open) => {
            if (!open) {
              setReference(undefined);
              setReferenceInteraction(false);
            }
          }}
          ariaLabel="Model reference"
          groups={() => references.browser.groups}
          owner={references.browser.ownerOf}
          integrationChoice={(showModels) => (
            <ModelIntegrationFilter
              browser={references.browser}
              onChange={(next) => {
                showModels();
                references.browser.show(next);
              }}
            />
          )}
          loading={references.browser.loading}
          presets={references.browser.presets}
          utilityModel={
            references.browser.offersUtilityModel ? configuration.configuredUtilityModel : undefined
          }
          activePreset={references.browser.presets.find(
            (preset) => preset.id === reference.model?.preset?.id,
          )}
          value={reference.model}
          error={
            references.problem(reference.model) ??
            configuration.catalog.error?.message ??
            references.error
          }
          onSelect={(model) =>
            insertReference(serializeModelReference(references.describe(model, reference.model)))
          }
          onSelectPreset={(preset) =>
            insertReference(
              serializeModelReference(references.describe(modelPresetConfiguration(preset))),
            )
          }
        />
      )}
      <SlashCommandCombobox
        recordingInToolbar
        dictation={!voiceOwnsInput && !referenceInteraction}
        recognitionOnly
        dictationSubmit={
          !store.editingMessage
            ? () => onSubmit(inputRef.current?.value ?? store.draft, "voice")
            : undefined
        }
        provisionalText={voiceOwnsInput ? conversation.workflow.provisionalInput : undefined}
        autoFocus={focusEnabled}
        leaveFocus={() =>
          leaveFocus?.() || (root?.navigationStore.focusMovedWhileOpening(store.id) ?? false)
        }
        focusEnabled={focusEnabled}
        parkFocusWhileDictating={parkFocusWhileDictating}
        parkFocusOnDraft={
          steppedRecent !== undefined &&
          steppedRecent === root?.appShellStore.activeConversation?.sessionId
        }
        focusRef={focusRef}
        data-cake-hint-key="i"
        data-dictation-submission-owner={store.id}
        aria-label={store.inputLabel}
        inputRef={(input) => {
          inputRef.current = input;
        }}
        commands={store.commands.slice()}
        focusRequestRevision={store.focusRequestRevision}
        focusRequestIsExplicit={store.focusRequestIsExplicit}
        suggestFiles={store.canSuggestFiles ? (prefix) => store.suggestFiles(prefix) : undefined}
        placeholder={store.placeholder}
        value={store.draft}
        inputHistoryRevision={store.inputHistoryRevision}
        onValueChange={(value) => store.setDraft(value)}
        sessionReferenceNames={sessionReferenceNames}
        sessionReferencePurposes={store.sessionReferencePurposes}
        onEditReference={
          configuration || sessionPicker
            ? (segment, anchor) => {
                suspendReferenceDictation();
                const selection = {
                  draft: store.draft,
                  start: segment.start,
                  end: segment.end,
                  text: segment.text,
                };
                if (segment.sessionId && sessionPicker) {
                  referenceAnchor.current = anchor;
                  setReference({ ...selection, kind: "session", editing: true });
                } else if (segment.model && configuration)
                  openReference(selection, anchor, segment.model);
                else setReferenceInteraction(false);
              }
            : undefined
        }
        onContextMenu={(event) => {
          if (!inputRef.current) return;
          // Desktop needs Chromium's default event to supply native spelling suggestions.
          // Browser clients still replace the browser menu with Cake's menu.
          if (!window.cake) event.preventDefault();
          openMenu(event.clientX, event.clientY);
        }}
        onPaste={(event) => {
          const text = store.canPasteText ? event.clipboardData.getData("text/plain") : "";
          const readsImages = store.canPasteImages || store.rejectsPastedImages;
          const images = readsImages
            ? [...event.clipboardData.files].filter((file) => file.type.startsWith("image/"))
            : [];
          if (readsImages && images.length === 0)
            for (const item of event.clipboardData.items) {
              if (!item.type.startsWith("image/")) continue;
              const file = item.getAsFile();
              if (file) images.push(file);
            }
          // A text-only model refuses the image, but any copied text still pastes natively.
          if (images.length > 0 && !store.canPasteImages) store.rejectPastedImages();
          if (images.length > 0 && store.canPasteImages) {
            event.preventDefault();
            // A screenshot copy offers both formats. Suppressing native paste for the image
            // must not throw away its numbered annotation text (or paste it twice).
            if (text && !isLargePaste(text)) {
              const input = inputRef.current;
              if (!input) return;
              store.setDraft(
                input.value.slice(0, input.selectionStart) +
                  text +
                  input.value.slice(input.selectionEnd),
              );
            } else if (text) store.addPastedText(text);
            void store.addPastedImages(images);
          } else if (store.canPasteText && isLargePaste(text)) {
            event.preventDefault();
            store.addPastedText(text);
          }
        }}
        onDrop={dropSession}
        onSubmit={onSubmit}
        onEscape={store.canStop ? () => void store.abort() : undefined}
      />
    </>
  );
});
