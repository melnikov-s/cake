import { useEffect, useState } from "react";
import { observer } from "r-state-tree/react";
import {
  BROWSER_ADDRESS_MAX_LENGTH,
  browserHomeProblem,
  DEFAULT_BROWSER_URL,
} from "../../contracts/browser/browser-address";
import type { BrowserPreferencesStore } from "../stores/BrowserPreferencesStore";
import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { Input } from "./ui/input";

export const SettingsBrowserSection = observer(function SettingsBrowserSection({
  preferences,
}: {
  preferences: BrowserPreferencesStore;
}) {
  const saved = preferences.homeUrl;
  const [draft, setDraft] = useState(saved);
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    setDraft(saved);
    setProblem(undefined);
  }, [saved]);
  const apply = () => {
    const url = draft.trim();
    const found = browserHomeProblem(url);
    setProblem(found);
    if (!found && url !== saved) void preferences.change({ _tag: "SetHome", scope: null, url });
  };
  return (
    <SettingsSection titleId="browser-home-title" title="All projects">
      <SettingsGroup>
        <SettingsRow
          id="setting-browser-home"
          label="Home page"
          description="Opens in new browser pages and from the Home button. A project can have its own in Project settings."
          error={problem}
        >
          {(field) => (
            <Input
              {...field}
              dictation={false}
              className="font-mono"
              spellCheck={false}
              maxLength={BROWSER_ADDRESS_MAX_LENGTH}
              placeholder={DEFAULT_BROWSER_URL}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setProblem(undefined);
              }}
              onBlur={apply}
              onKeyDown={(event) => {
                if (event.key === "Enter") apply();
              }}
            />
          )}
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
});
