import { Badge } from "./ui/badge";
import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { observer } from "r-state-tree/react";
import type { McpSettingsStore } from "../stores/McpSettingsStore";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { EditIcon, ReloadIcon, TrashIcon } from "./ui/icons";
import { Input } from "./ui/input";
import { MetaList } from "./ui/meta-list";
import { Switch } from "./ui/switch";
import { Select } from "./ui/select";
import { Textarea } from "./ui/textarea";
import { Callout } from "./ui/callout";
import { mcpSessionActions, mcpText } from "../lib/mcp-config-draft";
import { SettingsToggle } from "./settings/settings-toggle";

const exposureLabels = new Map([
  ["codemode", "Codemode"],
  ["deferred", "Tool search"],
  ["direct", "Direct"],
  ["hidden", "Hidden"],
]);
const actionLabels = { login: "Sign in", logout: "Sign out", reconnect: "Reconnect" };

export const SettingsMcpSection = observer(function SettingsMcpSection({
  settings,
}: {
  settings: McpSettingsStore;
}) {
  const target = settings.projectScope ? "project" : "backend";
  // They stay in place while one of them runs, when the session itself is no longer idle.
  const sessionActions = settings.nativeActionsAvailable || settings.authenticating;
  return (
    <SettingsSection
      titleId="mcp-settings-title"
      title="Connected servers"
      aria-label="MCP configuration"
      actions={
        <>
          <IconButton
            tooltip="Refresh MCP"
            disabled={settings.busy || settings.authenticating}
            onClick={() => void settings.load()}
          >
            <ReloadIcon />
          </IconButton>
          <Button
            variant="outline"
            size="sm"
            disabled={settings.busy || settings.authenticating || settings.editing}
            onClick={() => void settings.load(true)}
          >
            Reveal configured secrets
          </Button>
          <Button
            size="sm"
            disabled={settings.busy || !settings.scopeMatches || settings.authenticating}
            onClick={() => settings.add()}
          >
            Add MCP server
          </Button>
        </>
      }
    >
      <SettingsGroup>
        <SettingsRow
          label="Configuration scope"
          description={
            settings.projectScope && settings.projectPath
              ? settings.projectPath
              : "Project entries override backend-wide servers of the same name."
          }
          help={
            settings.projectScope
              ? "Sign in, Sign out and Reconnect appear while a session of this project is open and idle."
              : "Choose the current project to sign in to a server, sign out or reconnect."
          }
        >
          {(field) => (
            <Select
              {...field}
              aria-label="MCP configuration scope"
              value={settings.projectScope ? "project" : "backend"}
              disabled={settings.busy || settings.authenticating}
              onChange={(event) => void settings.selectScope(event.target.value === "project")}
            >
              <option value="backend">Backend-wide (personal)</option>
              <option value="project" disabled={!settings.projectPath}>
                Current project
              </option>
            </Select>
          )}
        </SettingsRow>
        {!settings.busy && settings.snapshot && settings.entries.length === 0 && (
          <p className="px-3.5 py-3 text-xs text-muted-foreground">No MCP servers configured.</p>
        )}
        {settings.entries.map((entry) => (
          <div
            key={`${entry.scope}:${entry.name}`}
            role="group"
            aria-label={`MCP server ${entry.name} (${entry.scope})`}
            className="@container min-w-0 px-3.5 py-2.5"
          >
            <div className="flex min-w-0 flex-col gap-2 @min-[36rem]:flex-row @min-[36rem]:items-center @min-[36rem]:justify-between @min-[36rem]:gap-4">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <strong className="font-medium text-foreground">{entry.name}</strong>
                  <MetaList
                    items={[
                      settings.projectScope && (entry.scope === "project" ? "Project" : "Backend"),
                      exposureLabels.get(String(entry.config.exposure ?? "codemode")) ??
                        String(entry.config.exposure),
                      entry.scope !== target && entry.config.enabled === false && "Off",
                    ]}
                  />
                  {entry.overridden && <Badge size="xs">Overridden by the project</Badge>}
                </div>
                {mcpText(entry.config.description) && (
                  <span>{mcpText(entry.config.description)}</span>
                )}
                <code className="truncate" title={entry.source}>
                  {entry.source}
                </code>
              </div>
              <div
                role="group"
                aria-label={`Actions for ${entry.name}`}
                className="flex shrink-0 flex-wrap items-center gap-1.5"
              >
                {!entry.overridden &&
                  sessionActions &&
                  mcpSessionActions(entry.config).map((action) => (
                    <Button
                      key={action}
                      variant="outline"
                      size="sm"
                      aria-label={`${actionLabels[action]} ${entry.name}`}
                      disabled={settings.busy || settings.authenticating}
                      onClick={() => void settings.nativeAction(entry.name, action)}
                    >
                      {actionLabels[action]}
                    </Button>
                  ))}
                {entry.scope === target ? (
                  <>
                    <IconButton
                      tooltip="Edit"
                      ariaLabel={`Edit ${entry.name}`}
                      disabled={settings.busy || settings.authenticating}
                      onClick={() => settings.edit(entry)}
                    >
                      <EditIcon />
                    </IconButton>
                    <IconButton
                      tooltip="Remove"
                      ariaLabel={`Remove ${entry.name}`}
                      disabled={settings.busy || settings.authenticating}
                      onClick={() => void settings.mutate(entry.name, "remove")}
                    >
                      <TrashIcon />
                    </IconButton>
                    <Switch
                      className="ml-1"
                      aria-label={`Enable ${entry.name}`}
                      checked={entry.config.enabled !== false}
                      disabled={settings.busy || settings.authenticating}
                      onCheckedChange={(enabled) =>
                        void settings.mutate(entry.name, enabled ? "enable" : "disable")
                      }
                    />
                  </>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Override ${entry.name} in Project`}
                    disabled={settings.busy || settings.authenticating}
                    onClick={() => settings.edit(entry)}
                  >
                    Override
                  </Button>
                )}
              </div>
            </div>
          </div>
        ))}
      </SettingsGroup>
      {settings.snapshot && !settings.scopeMatches && (
        <Callout variant="warning">
          The current Project changed. Refresh MCP settings before editing.
        </Callout>
      )}
      {settings.error && <Callout variant="error">{settings.error}</Callout>}
      {settings.notice && <Callout variant="info">{settings.notice}</Callout>}
      {settings.busy && (
        <p role="status" className="px-0.5 text-xs text-muted-foreground">
          Updating MCP settings…
        </p>
      )}
      {settings.authenticating && (
        <p role="status" className="px-0.5 text-xs text-muted-foreground">
          Running native Pi command… Sign-in can be cancelled in its native dialog.
        </p>
      )}
      {settings.editing && settings.scopeMatches && (
        <SettingsGroup aria-label="MCP server editor">
          <SettingsRow label="Server name">
            {(field) => (
              <Input
                {...field}
                dictation={false}
                aria-label="MCP server name"
                className="font-mono"
                value={settings.name}
                disabled={settings.existing || settings.busy}
                onChange={(event) => {
                  settings.name = event.target.value;
                }}
              />
            )}
          </SettingsRow>
          <SettingsRow label="Transport">
            {(field) => (
              <Select
                {...field}
                aria-label="MCP transport"
                value={settings.transport}
                onChange={(event) => {
                  settings.transport = event.target.value;
                }}
              >
                <option value="stdio">Local executable (stdio)</option>
                <option value="http">Streamable HTTP</option>
              </Select>
            )}
          </SettingsRow>
          <SettingsRow label={settings.transport === "stdio" ? "Executable" : "HTTP URL"}>
            {(field) => (
              <Input
                {...field}
                dictation={false}
                aria-label="MCP executable or URL"
                className="font-mono"
                value={settings.endpoint}
                onChange={(event) => {
                  settings.endpoint = event.target.value;
                }}
              />
            )}
          </SettingsRow>
          {settings.transport === "stdio" && (
            <>
              <SettingsRow label="Arguments (one per line)" control="stacked">
                {(field) => (
                  <Textarea
                    {...field}
                    dictation={false}
                    aria-label="MCP arguments"
                    font="mono"
                    value={settings.args}
                    onChange={(event) => {
                      settings.args = event.target.value;
                    }}
                  />
                )}
              </SettingsRow>
              <SettingsRow label="Working directory">
                {(field) => (
                  <Input
                    {...field}
                    dictation={false}
                    aria-label="MCP working directory"
                    className="font-mono"
                    value={settings.cwd}
                    onChange={(event) => {
                      settings.cwd = event.target.value;
                    }}
                  />
                )}
              </SettingsRow>
              <SettingsRow label="Environment (JSON)" control="stacked">
                {(field) => (
                  <Textarea
                    {...field}
                    dictation={false}
                    aria-label="MCP environment"
                    font="mono"
                    value={settings.env}
                    onChange={(event) => {
                      settings.env = event.target.value;
                    }}
                  />
                )}
              </SettingsRow>
            </>
          )}
          <SettingsRow label="Description">
            {(field) => (
              <Input
                {...field}
                aria-label="MCP description"
                value={settings.description}
                onChange={(event) => {
                  settings.description = event.target.value;
                }}
              />
            )}
          </SettingsRow>
          <SettingsRow label="Tool exposure">
            {(field) => (
              <Select
                {...field}
                aria-label="MCP tool exposure"
                value={settings.exposure}
                onChange={(event) => {
                  settings.exposure = event.target.value;
                }}
              >
                <option value="codemode">Codemode (discovered in scripts)</option>
                <option value="deferred">Deferred (tool search)</option>
                <option value="direct">Direct (declared to model)</option>
                <option value="hidden">Hidden (unreachable)</option>
              </Select>
            )}
          </SettingsRow>
          <SettingsToggle
            label="Enabled in configuration"
            description="Connect when an eligible session starts or reloads."
            checked={settings.enabled}
            onChange={(value) => {
              settings.enabled = value;
            }}
          />
          <SettingsRow label="Advanced configuration (JSON)" control="stacked">
            {(field) => (
              <Textarea
                {...field}
                dictation={false}
                aria-label="MCP advanced configuration"
                font="mono"
                rows={5}
                value={settings.advanced}
                onChange={(event) => {
                  settings.advanced = event.target.value;
                }}
              />
            )}
          </SettingsRow>
          <div className="flex items-center justify-end gap-2 px-3.5 py-2.5">
            <Button
              variant="outline"
              size="sm"
              disabled={settings.busy}
              onClick={() => settings.cancelEdit()}
            >
              Cancel edit
            </Button>
            <Button
              size="sm"
              disabled={settings.busy || !settings.name.trim() || !settings.endpoint.trim()}
              onClick={() => void settings.save()}
            >
              Save MCP server
            </Button>
          </div>
        </SettingsGroup>
      )}
    </SettingsSection>
  );
});
