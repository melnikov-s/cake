import { SearchInput } from "./ui/search-input";
import { useState } from "react";
import { observer } from "r-state-tree/react";
import { parseVocabularyWord } from "../../contracts/dictation/vocabulary";
import type { DictationStore } from "../stores/DictationStore";
import { SettingsChangeMark, useSettingChange } from "./settings/settings-change-mark";
import { Button } from "./ui/button";
import { HelpTip } from "./ui/help-tip";
import { IconButton } from "./ui/icon-button";
import { EditIcon, TrashIcon } from "./ui/icons";
import { Input } from "./ui/input";
import { Callout } from "./ui/callout";

const vocabularyTarget = "setting-dictation-vocabulary";

export const SettingsDictationVocabulary = observer(function SettingsDictationVocabulary({
  store,
}: {
  store: DictationStore;
}) {
  const vocabulary = store.vocabulary;
  const changedWord = useSettingChange(vocabularyTarget)?.settings[0]?.label;
  const page = vocabulary.page;
  const empty = page?.entries.length === 0 && !vocabulary.query;
  const state = store.state;
  const [draft, setDraft] = useState<{
    id?: string;
    text: string;
    aliases: string;
    revision: number;
  }>();
  const [validation, setValidation] = useState<string>();
  const save = async () => {
    if (!draft) return;
    const word = {
      text: draft.text,
      aliases: draft.aliases.trim() ? draft.aliases.split(",").map((alias) => alias.trim()) : [],
    };
    const decoded = parseVocabularyWord(word);
    if (!decoded) {
      setValidation(
        "Use 3–80 characters per word or phrase and up to 5 comma-separated aliases. No control characters.",
      );
      return;
    }
    setValidation(undefined);
    const change = draft.id
      ? { action: "update" as const, id: draft.id, expectedRevision: draft.revision, ...decoded }
      : { action: "add" as const, expectedRevision: draft.revision, ...decoded };
    if (await vocabulary.change(change)) {
      setDraft(undefined);
      setValidation(undefined);
    }
  };
  return (
    <div id={vocabularyTarget} className="scroll-mt-8 grid gap-2 px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-4">
        <div className="grid min-w-0 gap-0.5">
          <div className="flex items-center gap-1">
            <h4 className="text-xs font-medium">Custom vocabulary</h4>
            <HelpTip
              id="custom-vocabulary-help"
              subject="Custom vocabulary"
              text="Recognized on this Mac, with or without text cleanup. An alias is a common mishearing. Cake prefers your spelling when the audio fits it, but the alias can still be recognized as a word. The first preparation can take several seconds. Changes apply when you next focus a text field and speak."
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {empty
              ? "No custom words yet. Add names or company terms you use."
              : "Names and terms Cake should spell your way."}
          </p>
        </div>
        {!page?.entries.some(({ text }) => text === changedWord) && (
          <SettingsChangeMark targetId={vocabularyTarget} />
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={!page || !!draft || vocabulary.busy}
          onClick={() => {
            if (page) {
              setDraft({ text: "", aliases: "", revision: page.revision });
              setValidation(undefined);
            }
          }}
        >
          Add word
        </Button>
      </div>
      {!state?.vocabularyInstalled && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="min-w-0 flex-1 basis-64 text-xs text-muted-foreground">
            Saved words need one more download to work. They make dictation slower to respond and
            use more memory.
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={
              !state?.supported ||
              !state.engineAvailable ||
              store.busy ||
              state.status === "installing"
            }
            onClick={() => void store.install(true)}
          >
            Download vocabulary encoder (103 MB)
          </Button>
        </div>
      )}
      {page && !empty && (
        <SearchInput
          label="Search custom vocabulary"
          placeholder="Search words and aliases…"
          value={vocabulary.query}
          onValueChange={(query) => vocabulary.search(query)}
        />
      )}
      {!page && !vocabulary.error && (
        <p className="text-xs text-muted-foreground" role="status">
          Loading vocabulary…
        </p>
      )}
      {page?.entries.length === 0 && vocabulary.query && (
        <p className="text-xs text-muted-foreground">No matching words or aliases.</p>
      )}
      {page?.entries.map((entry) => (
        <div key={entry.id} className="flex items-center justify-between gap-3">
          <div className="min-w-0 text-xs">
            <strong className="break-words font-medium">{entry.text}</strong>
            {entry.aliases.length > 0 && (
              <p className="break-words text-xs text-muted-foreground">
                Aliases: {entry.aliases.join(", ")}
              </p>
            )}
          </div>
          <div className="flex shrink-0 gap-1">
            {entry.text === changedWord && <SettingsChangeMark targetId={vocabularyTarget} />}
            <IconButton
              tooltip="Edit"
              ariaLabel={`Edit ${entry.text}`}
              disabled={!!draft || vocabulary.busy}
              onClick={() => {
                setDraft({
                  id: entry.id,
                  text: entry.text,
                  aliases: entry.aliases.join(", "),
                  revision: page.revision,
                });
                setValidation(undefined);
              }}
            >
              <EditIcon />
            </IconButton>
            <IconButton
              tooltip="Remove"
              ariaLabel={`Remove ${entry.text}`}
              disabled={!!draft || vocabulary.busy}
              onClick={() =>
                void vocabulary.change({
                  action: "remove",
                  id: entry.id,
                  expectedRevision: page.revision,
                })
              }
            >
              <TrashIcon />
            </IconButton>
          </div>
        </div>
      ))}
      {page && (vocabulary.offset > 0 || page.nextOffset !== null) && (
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={vocabulary.offset === 0}
            onClick={() => vocabulary.go(Math.max(0, vocabulary.offset - 20))}
          >
            Previous words
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={page.nextOffset === null}
            onClick={() => {
              if (page.nextOffset !== null) vocabulary.go(page.nextOffset);
            }}
          >
            Next words
          </Button>
        </div>
      )}
      {draft && (
        <div className="grid gap-3 rounded-md bg-muted/50 p-3">
          <label className="grid gap-1 text-xs">
            Preferred spelling
            <Input
              disabled={vocabulary.busy}
              value={draft.text}
              maxLength={80}
              onChange={(event) => setDraft({ ...draft, text: event.target.value })}
            />
          </label>
          <label className="grid gap-1 text-xs">
            Aliases / common misrecognitions (optional)
            <Input
              disabled={vocabulary.busy}
              value={draft.aliases}
              placeholder="Comma-separated aliases"
              onChange={(event) => setDraft({ ...draft, aliases: event.target.value })}
            />
          </label>
          <div className="flex gap-2">
            <Button size="sm" disabled={vocabulary.busy} onClick={() => void save()}>
              Save word
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={vocabulary.busy}
              onClick={() => {
                setDraft(undefined);
                setValidation(undefined);
                void vocabulary.refresh();
              }}
            >
              Cancel word edit
            </Button>
          </div>
        </div>
      )}
      {(validation || vocabulary.error) && (
        <Callout variant="error">
          {validation ?? vocabulary.error}
          {vocabulary.error && !draft && (
            <Button size="sm" variant="outline" onClick={() => void vocabulary.refresh()}>
              Retry vocabulary
            </Button>
          )}
        </Callout>
      )}
    </div>
  );
});
