import { SettingsRow } from "./settings/settings-row";
import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { defaultRecentCount } from "../../utils/left-toolbar-preferences";
import { observer } from "r-state-tree/react";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { FilePicker } from "./ui/file-picker";
import { SegmentedControlButton, SegmentedControlGroup } from "./ui/segmented-control";
import { useTouchLayout } from "../lib/phone-layout";
import { SettingsThemeGallery } from "./settings-theme-gallery";
import { SettingsChangeMark } from "./settings/settings-change-mark";
import { SettingsToggle } from "./settings/settings-toggle";
import { SettingsFollowCake } from "./settings/settings-follow-cake";
import type { AppearanceKey } from "../../contracts/application/appearance";
import type { AppearanceSettingsStore } from "../stores/AppearanceSettingsStore";

export const SettingsAppearanceSection = observer(function SettingsAppearanceSection({
  appearance,
}: {
  appearance: AppearanceSettingsStore;
}) {
  // The toolbar is a drawer there, so the saved Auto-hide and Layout have no effect to offer.
  const toolbarDrawer = useTouchLayout();
  const follow = (setting: AppearanceKey, label: string) => (
    <SettingsFollowCake appearance={appearance} setting={setting} label={label} />
  );
  return (
    <SettingsSection titleId="appearance-title" title="Appearance">
      <SettingsGroup>
        <div id="setting-theme" className="grid scroll-mt-8 gap-3 px-3.5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControlGroup aria-label="Appearance mode" className="w-fit">
              {(["light", "dark", "system"] as const).map((mode) => (
                <SegmentedControlButton
                  key={mode}
                  active={appearance.theme === mode}
                  onClick={() => appearance.setTheme(mode)}
                >
                  {mode === "system" ? "System" : mode === "light" ? "Light" : "Dark"}
                </SegmentedControlButton>
              ))}
            </SegmentedControlGroup>
            {follow("theme", "mode")}
            <SettingsChangeMark targetId="setting-theme" />
          </div>
          <div className="-mx-3.5 divide-y divide-border/60 border-y border-border/60">
            <div>
              <SettingsToggle
                id="setting-dynamic-theme"
                label="Dynamic Theme"
                description="Use a local schedule instead of Light, Dark, or System."
                note={follow("dynamicThemeEnabled", "Dynamic Theme")}
                checked={appearance.dynamicThemeEnabled}
                onChange={(enabled) => appearance.setDynamicThemeEnabled(enabled)}
              />
              {appearance.dynamicThemeEnabled && (
                <div id="setting-dark-times" className="grid scroll-mt-8 gap-2 px-3.5 pb-3">
                  <div className="flex flex-wrap items-end gap-3 text-xs font-medium">
                    <label className="grid min-w-32 gap-1.5">
                      Dark starts
                      <Input
                        type="time"
                        value={appearance.darkStart}
                        onChange={(event) => appearance.setDarkTime("start", event.target.value)}
                      />
                    </label>
                    <label className="grid min-w-32 gap-1.5">
                      Dark ends
                      <Input
                        type="time"
                        value={appearance.darkEnd}
                        onChange={(event) => appearance.setDarkTime("end", event.target.value)}
                      />
                    </label>
                    <SettingsChangeMark targetId="setting-dark-times" />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    If the times match, Cake stays light.
                  </p>
                </div>
              )}
            </div>
            <SettingsToggle
              id="setting-blinders-mode"
              label="Blinders Mode"
              description="Shade bright chat images in dark mode. Remove blinders on individual images."
              note={follow("blindersEnabled", "Blinders Mode")}
              checked={appearance.blindersEnabled}
              onChange={(enabled) => appearance.setBlindersEnabled(enabled)}
            />
          </div>
          <SettingsThemeGallery appearance={appearance} mode="light" />
          <SettingsThemeGallery appearance={appearance} mode="dark" />
          <div className="flex flex-wrap items-center gap-2">
            <FilePicker
              disabled={appearance.importing}
              onFiles={(files) => void appearance.importThemeFiles(files)}
            >
              Import VS Code theme
            </FilePicker>
            <FilePicker
              directory
              disabled={appearance.importing}
              onFiles={(files) => void appearance.importThemeFiles(files)}
            >
              Import theme folder
            </FilePicker>
          </div>
          {appearance.themeSource && appearance.themeEntries.length > 1 ? (
            <Select
              aria-label="Theme source"
              value={appearance.selectedEntry}
              onChange={(event) => appearance.importEntry(event.target.value)}
            >
              {appearance.themeEntries.map((path) => (
                <option key={path} value={path}>
                  {path}
                </option>
              ))}
            </Select>
          ) : null}
          {appearance.selectionMessage ? (
            <p
              role="status"
              className="sticky bottom-0 z-10 rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground shadow-xs"
            >
              {appearance.selectionMessage}
            </p>
          ) : null}
          {appearance.importError ? (
            <p role="alert" className="text-xs text-destructive">
              {appearance.importError}
            </p>
          ) : null}
        </div>
        <div
          id="setting-left-toolbar"
          className="grid scroll-mt-8 divide-y divide-border/60 pt-3"
          role="group"
          aria-labelledby="left-toolbar-title"
        >
          <h3 id="left-toolbar-title" className="px-3.5 pb-1 text-xs font-semibold">
            Left toolbar
          </h3>
          {!toolbarDrawer && (
            <>
              <SettingsToggle
                id="setting-left-toolbar-auto-hide"
                label="Auto-hide"
                description="Reveal at the left edge, or use Shift+Tab to reach the toolbar controls."
                checked={appearance.leftToolbar.preferences.autoHide}
                onChange={(autoHide) => void appearance.leftToolbar.change({ autoHide })}
              />
              <SettingsRow
                id="setting-left-toolbar-layout"
                controlId="left-toolbar-layout"
                label="Layout"
                description="Dynamic shows icons and expands on hover or keyboard focus. It needs Auto-hide off."
                help="Turning Auto-hide off restores your previous layout. In the native editor, tapping the left edge also shows the toolbar. Escape closes it after any open menu."
              >
                {(field) => (
                  <Select
                    {...field}
                    value={appearance.leftToolbar.preferences.layout}
                    onChange={(event) => {
                      const layout = event.target.value;
                      if (layout === "full" || layout === "slim" || layout === "dynamic")
                        void appearance.leftToolbar.change({ layout });
                    }}
                  >
                    <option value="full">Full (icons and names)</option>
                    <option value="slim">Slim (icons only)</option>
                    <option value="dynamic" disabled={appearance.leftToolbar.preferences.autoHide}>
                      Dynamic
                    </option>
                  </Select>
                )}
              </SettingsRow>
            </>
          )}
          <SettingsRow
            id="setting-left-toolbar-recents"
            controlId="left-toolbar-recents"
            label="Recent conversations"
          >
            {(field) => (
              <Select
                {...field}
                value={appearance.leftToolbar.preferences.recentCount ?? defaultRecentCount}
                onChange={(event) =>
                  void appearance.leftToolbar.change({ recentCount: Number(event.target.value) })
                }
              >
                {Array.from({ length: 11 }, (_, count) => (
                  <option key={count} value={count}>
                    {count || "Off"}
                  </option>
                ))}
              </Select>
            )}
          </SettingsRow>
          <div className="px-3.5 empty:hidden">
            {appearance.leftToolbar.error && (
              <p role="alert" className="text-xs text-destructive">
                {appearance.leftToolbar.error}
              </p>
            )}
          </div>
        </div>
        <SettingsRow
          id="setting-work-log-view"
          controlId="work-log-view"
          label="Work log view"
          description="Auto shows a diff for work that changed files and a log for the rest. Diff keeps the rest closed."
          note={follow("workLogViewMode", "Work log view")}
        >
          {(field) => (
            <Select
              {...field}
              value={appearance.workLogViewMode}
              onChange={(event) => {
                const mode = event.target.value;
                if (mode === "auto" || mode === "diff" || mode === "log")
                  appearance.setWorkLogViewMode(mode);
              }}
            >
              <option value="auto">Auto</option>
              <option value="diff">Diff</option>
              <option value="log">Log</option>
            </Select>
          )}
        </SettingsRow>
        <SettingsRow
          id="setting-work-log-detail"
          controlId="work-log-detail"
          label="Work log detail"
          note={follow("workLogsExpansion", "Work log detail")}
        >
          {(field) => (
            <Select
              {...field}
              value={appearance.workLogsExpansion}
              onChange={(event) => {
                const expansion = event.target.value;
                if (
                  expansion === "collapsed" ||
                  expansion === "expanded" ||
                  expansion === "fully-expanded"
                )
                  appearance.setWorkLogsExpansion(expansion);
              }}
            >
              <option value="collapsed">Collapsed</option>
              <option value="expanded">Compact</option>
              <option value="fully-expanded">Full</option>
            </Select>
          )}
        </SettingsRow>
        <SettingsToggle
          id="setting-project-avatars"
          label="Project avatars"
          description="Show project icons in the sidebar."
          note={follow("projectAvatarsEnabled", "Project avatars")}
          checked={appearance.projectAvatarsEnabled}
          onChange={(enabled) => appearance.setProjectAvatarsEnabled(enabled)}
        />
        <SettingsToggle
          id="setting-session-avatars"
          label="Session avatars"
          description="Show label-colored sidebar icons and character avatars in chat."
          note={follow("sessionAvatarsEnabled", "Session avatars")}
          checked={appearance.sessionAvatarsEnabled}
          onChange={(enabled) => appearance.setSessionAvatarsEnabled(enabled)}
        />
        <SettingsToggle
          id="setting-sidebar-characters"
          label="Show session characters"
          description="Use characters instead of small squares for sidebar sessions."
          note={follow("sidebarCharactersEnabled", "Show session characters")}
          checked={appearance.sidebarCharactersEnabled}
          onChange={(enabled) => appearance.setSidebarCharactersEnabled(enabled)}
        />
        {/* Cake's own is only in the to-do panel. Here it is what can follow Cake again. */}
        {appearance.device !== undefined && (
          <SettingsRow
            id="setting-todo-list-layout"
            controlId="todo-list-layout"
            label="To-do list layout"
            note={follow("todoListLayout", "To-do list layout")}
          >
            {(field) => (
              <Select
                {...field}
                value={appearance.todoListLayout}
                onChange={(event) => {
                  const layout = event.target.value;
                  if (layout === "flat" || layout === "project")
                    appearance.setTodoListLayout(layout);
                }}
              >
                <option value="flat">Flat list</option>
                <option value="project">Group by project</option>
              </Select>
            )}
          </SettingsRow>
        )}
      </SettingsGroup>
    </SettingsSection>
  );
});
