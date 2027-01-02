# Integrations

Pi runs sessions by default. Other agents plug in as integrations. There are two kinds:

- **Built-in** integrations ship inside Cake and are updated with it. Each one starts off; see [Built-in integrations](#built-in-integrations).
- **Installed** integrations are TypeScript files you add and approve; see [Install a trusted integration](#install-a-trusted-integration).

## Built-in integrations

**Settings → Integrations** lists every built-in integration with a switch. An agent can use `settings.integrations.set-enabled` with `{ "id": "cake.example", "enabled": true }`. No file or SHA-256 approval is needed, because the code is part of Cake.

- **While it is off**, Cake knows only its ID, name and description. Its code is not loaded, nothing is started, and its models are not in any picker. If it supplies `readHistory`, its sessions can still be read.
- **Turning it on** loads it, gives it the private directory `state/integration-data/<id>` and registers it. If any of that fails, it stays off and Settings shows the error.
- **The choice is saved** in `state/builtin-integrations.json` under Cake home, not in the app, so restarts and app updates keep it. If one that is on fails to load at startup, it stays on with an error; Cake and other integrations still start.
- **Turning it off** first asks if open sessions would close. Sessions, history and the private directory are kept. With `readHistory`, a session still shows its conversation, with a button that turns the integration back on. Without it, the session says the integration is turned off, and reopens once it is on again.

**If an ID clashes**, there is still only one entry per ID:

- You cannot install a file that uses a built-in integration's ID.
- If you installed that ID before Cake shipped the built-in one, yours keeps running. Its row says that Cake includes its own. Remove yours, and the built-in one appears, switched off.

### Add a built-in integration

1. **Write the adapter** in its own folder, for example `src/services/integrations/builtin/claude/`. Default-export a function that returns a new `CakeIntegration`. It must be a function: Node loads a module once, so turning the integration off and on again needs a fresh object.
2. **List it** in [`builtinIntegrations.ts`](../../src/services/integrations/builtin/builtinIntegrations.ts), with a permanent ID, a name, a one-line description and an [icon](#icons):

   ```ts
   {
     id: "cake.claude",
     name: "Claude",
     description: "Runs your installed Claude Code",
     icon: { mimeType: "image/png", data: claudeIcon.slice(claudeIcon.indexOf(",") + 1) },
     load: () => import("./claude/adapter"),
   }
   ```

   `load` must be a dynamic `import()`, and nothing else may import the adapter. A static import would load it for everyone.

3. **Add npm packages to `dependencies`**, not `devDependencies`. The build leaves `dependencies` out of the bundle and ships them in `node_modules`, so a package can still find its own files. The adapter can import them normally; they load with the adapter.
4. **Never ship a vendor's large program.** Use the copy the user installed. Exclude the package that contains it in both `pnpm.ignoredOptionalDependencies` (`package.json`, and the matching list in `pnpm-lock.yaml`) and `files` (`electron-builder.yml`). The Claude Agent SDK's `claude-agent-sdk-*` packages are already excluded, so its adapter must set `pathToClaudeCodeExecutable`.
5. **Keep sessions readable while it is off, if you can.** Supply `readHistory` on the entry. It returns an `IntegrationHistory` that reads saved conversations by itself. Cake calls it only when someone looks at a session whose integration is off or failed to start, so it must not load or start the agent.
6. **Keep loading and `initialize` quick and offline.** They run on every start while the integration is on. Report a missing program or sign-in from `models.catalog` or `open`, not by failing `initialize`.

Add an entry only once its adapter works; users see every entry. Tests supply their own list instead: pass `builtinIntegrations` to `makeBackendLive`, or start Electron with `CAKE_ELECTRON_SMOKE=1` and `CAKE_SMOKE_BUILTIN_INTEGRATIONS='[{"id","name","description","module"}]'`, where `module` is an absolute path to an ES module. `pnpm test:packaged` checks that such a module can use an npm package inside the packaged app, that the choice survives replacing the app, and that no oversized program was shipped.

## Icons

An icon marks every session that runs on an integration. Pi sessions have none, so any icon means "not Pi". It leads the line under the title in session lists and search, and appears in the bar above the composer and on the model button below it. The left rail's tiles are too small for it, so they name the integration in their tooltip. The `#` picker shows it in its integration selector, on each section and beside each integration's presets and matches; the inserted chip names the integration in text only.

**Which icon is shown**, for example for Aquifer:

1. The one the user chose in **Settings → Integrations**, by clicking the icon beside the name. **Reset** removes the choice.
2. Otherwise the integration's own, such as `icon: "lake"` in its default export. A built-in integration lists it in `builtinIntegrations.ts`, so its sessions keep it while it is off. For a vendor's logo, keep a small PNG in the integration's folder and import it with `?inline`, as Claude does.
3. Otherwise a plug.

An agent can use `settings.integrations.set-icon` with `{ "id": "aquifer", "icon": "river" }`, `{ "icon": { "path": "~/lake.png" } }`, or `{ "icon": null }` to reset.

**What an icon can be:** one of Cake's names (`integrationIconNames`), or a PNG, JPEG, GIF or WebP of at most 750 KB. Integrations supply these, so Cake never takes SVG, HTML or a URL. It checks that the bytes really are an image, and only an `<img>` with a `data:` URL ever decodes them. If an integration's icon can't be used, the integration still runs, and Settings says why its icon isn't shown.

**The choice is saved** in `state/integration-icons.json` under Cake home, by integration ID. Updating, turning off or removing an integration keeps it. If the file is damaged, integrations show their own icons again.

**To show the icon somewhere new**, get the name and icon with `useIntegrationIdentity(integrations, id)`, which is `undefined` for Pi, and pass it to [`IntegrationIcon`](../../src/renderer/components/ui/integration-icon.tsx). To add an icon to the set, add its name to `integrationIconNames` and `src/integration-sdk.ts`, and its glyph to `src/renderer/lib/integration-icons.ts`; the type checker finds anything you miss.

## Claude

The built-in Claude integration (`cake.claude`) runs Project Sessions on the `claude` program the user already installed, through Anthropic's Agent SDK. The user's own sign-in, settings, hooks, skills, commands and MCP servers apply. It is called "Claude" everywhere, because Anthropic's branding rules don't allow "Claude Code" as a product name.

**Turning it on.** Switch on **Claude** in **Settings → Integrations**. The row then shows the account in use, such as `Max plan · ada@example.com`, or what is wrong and what to do:

| Problem                  | What the row says to do                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `claude` is missing      | Install Claude Code.                                                                                         |
| It is older than 2.1.327 | Run `claude update` in Terminal.                                                                             |
| It is signed out         | Run `claude auth login` in Terminal. Cake has no Claude sign-in of its own and stores no Claude credentials. |

Cake looks for `claude` on the login shell's `PATH`, then in `~/.local/bin` and `~/.claude/local`. To use one exact program, set `CAKE_CLAUDE_EXECUTABLE` to its path.

A company can install a launcher named `claude` that adds settings of its own, such as a proxy and extra models. Cake therefore passes no settings when it starts Claude Code: the two would clash, or the launcher would drop its own. Cake applies what it needs right after the start, before the first message: reading `AGENTS.md`, hiding skills that Cake doesn't use, and in a permanent chat no automatic compaction. These settings last for that one run, and nothing is written to the user's settings files.

**Who pays.** `ANTHROPIC_API_KEY` outranks a subscription in Claude Code, so Cake never passes on the one in its environment. To use a key on purpose, set it in Claude Code's own settings, for example with `apiKeyHelper`. The account row then says so.

A project's Claude settings, or a variable such as `ANTHROPIC_AUTH_TOKEN`, can choose a different account than the one in Settings. Cake passes those on, because company gateways need them. Each session therefore checks its own report, and shows a warning that names the account unless the report is clearly a subscription.

**Model button.** It shows the [integration's icon](#icons), then "Opus" and "High": what the session runs on, its model and its reasoning effort. The integration's name, such as Claude Code, is in the tooltip and the accessible name. Pi sessions show no icon. Claude Code reports the effort it really uses, after the user's own settings and company limits, and Cake shows that instead of the choice. Before Claude Code has answered, or in a draft, an untouched setting reads "Default effort": Cake never guesses the level. The report comes with all of the user's Claude settings, so `inUse` in `claude.ts` keeps only the model and effort.

**Model dialog.** It looks and works the same for every model. Integrations and Pi only supply data: Pi a list of levels and whether Fast mode exists, an integration its options. `describeModelSettings` in `src/renderer/lib/model-settings.ts` turns either into the same list of rows, with effort first. An integration's effort option always reads "Effort", with its levels capitalized; its other options keep their own labels and values. An option left alone reads "Default", with the level only if the catalog declares one. Nothing changes until **Apply**.

**Permissions.** Sessions run with full access and no approval prompts. When Claude Code asks its host about a call anyway, for example because of an `ask` rule in the user's settings, Cake allows it. `deny` rules in those settings still apply.

**One message, step by step.** For example, "Fix the greeting" in a reopened session:

1. Opening the session only read Claude Code's transcript file. Sending the message starts `claude --resume <session>`.
2. Cake sends the message under its own turn ID. Any Cake context travels in a separate `<cake_context>` block, so a restarted Cake can show exactly what the user typed.
3. Text, thinking and tool calls stream into rows. A row's ID comes from Claude's message or tool-call ID, so it is the same live, after a restart and in a fork. Cards depend on that.
4. If Claude calls `mcp__cake__cake`, Cake runs that tool in its own process and puts any card on the call's row.
5. Claude Code reports the result. Cake settles the turn, then sends the next queued message.

**Work in the background.** Claude Code lists its background tasks after every change. An agent among them is `backgroundWork`: the session stays open and counts as working. Any other task, such as a shell command or a monitor, is a `backgroundCommand`, which keeps the session open and [the Mac awake](../architecture/effect-architecture.md#keeping-the-mac-awake), but doesn't count as working. When a task ends, Claude usually gets a turn to read its report, however much later that begins. The session keeps saying `backgroundCommand` until none can follow: every task has ended, and Claude Code says that it is idle. Claude Code never says so between a report and the turn that reads it, and says it again if a task was stopped and no turn follows. It tells its state only if `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS` is set, which Cake does. Versions 2.1.327 (the oldest that Cake supports), 2.1.357 and 2.1.358 all do. If a program never tells its state, for example because a launcher drops that variable, Cake keeps count of the reports instead (`#unreadReports`). A report is read once Claude has taken a turn by itself for it, or once a request of the running turn went out after the report and a later tool result. Cake waits for a turn for each other report. If Claude Code reads several reports in one turn of Claude's own, none follows for the rest, and the task waits until someone stops it. If a task was stopped or is gone without a report, nothing tells whether a turn follows. A delegated task then fails with "Cake can’t tell whether Claude goes on", what it declared is withdrawn, and a message continues it.

**Stop after this step.** Claude Code calls Cake's `PostToolBatch` hook when every tool of a step has finished and its results are saved. If the user asked to stop there, the hook answers `continue: false`, and Claude Code ends the turn. Cake first takes back the steering that Claude hasn't read, which would otherwise start another turn. Background tasks keep running. When one ends, Claude can take a turn to read its report, as it does after any turn.

**What runs, and its output.** Cake shows each task in the chat, in the list of background activity and in the sidebar, with the description that Claude gave it ([`background.ts`](../../src/services/integrations/builtin/claude/background.ts)). The list comes from Claude Code; the output file comes from the structured result of the `Bash` call that started the task. Cake accepts that path only if it is `<this session>/tasks/<this task>.output`, never follows a link there, and reads its last 64 KB when the user opens the task. While a task runs, `fs.watch` tells when the file grows, at most once a second, and nothing reads it on a timer. A task counts as queued only if its last `[cake:…]` line says so, from [Cake's validation queue](agent-verification.md#shared-local-validation-lane); every other wait shows as running. Output that a command holds back, such as through `tail`, appears only when it is written. Agents and monitors have no readable output. Nothing of this is saved. An integration that only sets `backgroundWork` or `backgroundCommand` shows "Background work".

Stop ends the tasks, and then cancels whatever Claude Code still holds. A plain interrupt isn't enough: if a task has just ended, Claude would still take the turn that reads its report. If Claude Code doesn't answer, Cake ends the program.

Most tasks have a time limit in Claude Code, after which Claude gets a turn to go on. For a command it is 30 minutes, or the `timeout` that Claude gave it (two hours at most). For a monitor it is what Claude asked for, 30 minutes at most. A persistent monitor has no limit: it runs until Claude stops it with TaskStop, the user presses Stop or the session ends, and it keeps the session open until then. The monitor tool of Claude Code 2.1.358 doesn't offer to start one, but its results can still name one.

A delegated task isn't finished while anything runs in the background. Cake holds the end of its turn (`held` in `src/services/integrations/session.ts`): no report, no attention request and no landing, and the session shows as waiting for background work. If Claude takes a turn when the work ends, that turn belongs to the same task. It can declare readiness, also again after another commit, and its last message is the report. If it fails, is interrupted or ends with a crash (`own-turn-ended`), the task ends like that too, and what it declared never lands. If no turn follows, the task ends with what Claude said last. If the work is lost or Cake restarts, the task fails with one report that has what Claude said last, and anything it had declared is withdrawn, because Claude never saw how its work ended. Stop in the composer ends the work and the task, also between turns. No time limit of Cake's does. A message that is sent meanwhile goes out at once, and the task then ends with the last of its turns.

Claude Code doesn't say whether a command is a test run or a server: a task has only an ID, a type and a description. A server that Claude leaves running therefore delays the end of its task until Claude Code stops it at its time limit. A persistent monitor delays it until someone stops the monitor. A rule in `instructions.ts` tells Claude to stop servers before it finishes.

The agent's steps arrive as `task_progress` and become `progress` events.

Cake holds the queue itself and sends one message at a time, because Claude Code merges waiting messages and can't give one back for editing. Steering goes straight to the running turn, and Claude reads it after the step it is in. Until Claude Code reports that (`command_lifecycle`), the message shows as waiting, and can still be edited or withdrawn. Versions without that report show it as sent.

**What Claude starts with.** Everything here is in the context of every chat, so Cake leaves out what it doesn't need. In a new Project Chat this saves about 16,000 tokens.

- _System prompt._ `systemPrompt` in `instructions.ts` replaces Claude Code's own with a few rules, followed by Cake's instructions as a second block, which the Context dialog shows separately. Claude Code still sends the directory, platform, model, date and Git status in messages of its own.
- _Tools._ `claudeTools` in `session.ts` is the whole list of built-in tools. Claude's subagents, plan mode, worktrees and schedules are not on it, because Cake has its own. Neither is `AskUserQuestion`: a rule in the system prompt tells Claude to ask with Cake's `interview.open`. A session without the `cake` tool doesn't get that rule. `ToolSearch` keeps the tools of MCP servers out of the context until Claude needs them.
- _Skills and commands._ The user's own stay, and so do those of the project and of installed plugins. `ownSkillsOnly` in `claude.ts` hides the ones that come with Claude Code and the ones synced from claude.ai. Claude Code reads its skills before it gets these settings, so Cake then has it reload them. The menu offers only what is left.
- _Skills from Cake._ Claude Code doesn't read `~/.agents/skills`, `~/.pi/agent/skills`, a project's `.agents/skills` or Cake's own skills. `skill-plugins.ts` passes them as two plugins, so that the user can type `/skill:name` as on Pi, or `/cake:name` for Cake's own. Each skill is a copy of its `SKILL.md` with links to the files beside it, in `skill-plugins` in the integration's data directory. `disable-model-invocation` keeps them out of Claude's context. A skill that `~/.claude/skills` or the project's `.claude/skills` links to is left out, because Claude Code has it already. A running session keeps the copies it started with.

A [read-only subagent](agent-architecture.md#what-a-read-only-subagent-starts-with) starts with less (`minimalContext`). Its system prompt is only what Cake tells it. It has no `Edit`, `Write` or `Skill`, and sees `cake` by name until it loads it. Two environment variables (`minimalEnvironment` in `program.ts`) keep out `CLAUDE.md`, `AGENTS.md` and the instructions for commits and pull requests. The user's settings, hooks, `deny` rules and MCP servers still apply. Claude Code adds the instructions of each connected MCP server, which Cake can't leave out without losing the server.

A conversation that began with other instructions or tools keeps them when it resumes, because Claude Code records both in the transcript. A tool or skill that is gone answers with an error that says so. After the next compaction or Tool Prune, the conversation has the prompt, tools and skills above.

**Instructions.** Claude Code loads `AGENTS.md` itself, alongside `CLAUDE.md`, so Cake removes its own copy. It keeps the copy if the user disabled the Claude plugin that reads `AGENTS.md`. Claude Code reuses the system prompt a conversation started with, so when Cake's instructions change, the next message carries the new ones.

**Context meter.** Cake asks Claude Code for the size after each turn and after each compaction. Between a compaction and the next count the meter shows no size, and a count that Cake asked for before the compaction is ignored.

**Context dialog.** Claude Code reports how many tokens each part of its context takes. Cake asks for the full report only when the user opens or refreshes the view, because it uses Anthropic's token-counting API. An idle session starts `claude --resume` for the question, without saving anything, and ends it again. The text of each part comes from what Claude Code recorded in the transcript. That format is undocumented, so a missing or unknown record only leaves out the text, and the size stays.

**Slash commands.** The menu shows Cake's own commands, then the integration's. `/name` and `/sidechat` work in every integration, `/model` needs `configure`, `/schedule` needs `receipts`, and `/toolprune` needs `toolPrune`. Permanent chats also have `/instruct`. An integration's command wins over Cake's with the same name, in the menu and when it is typed. In Claude sessions that applies to Claude Code's `/model`. Before the first message there is no session to ask, so a new Project Session or permanent chat gets the list from `CakeIntegration.commands`, and Cake's commands win there.

**Tool Prune.** Claude Code can't remove tool activity from a conversation, so Cake continues in another Claude session:

1. `prune.ts` reads what Claude has in its context: everything since the latest compaction, including its summary. It writes the user's and Claude's messages, with their IDs, roles and order, to a new transcript file next to the original. Tool calls, results, reasoning and Claude Code's own notes stay out. No model runs, and nothing is sent again as new input.
2. Cake saves the new session's ID in the binding, in one write (`replaceNativeRef` in `SessionBindingStorage`).
3. Only then does the open session switch. The old `claude` ends, and `claude --resume` starts on the new file. It estimates how full the context is now, without a request to the API, and then waits for the next message. Until it has answered, or if it can't start, the context gauge shows the window with an unknown amount.

If a step before the switch fails, the session stays with the original. Cake never changes the original, and the notice at the prune names its ID, so it can be opened with `claude --resume` or attached to Cake. Earlier rows, with their tool activity, are still read from it, but only up to the prune: `store.ts` keeps the original's last line at that time (`prunedFrom.through`), so what the original does later by itself never shows up in the pruned session, nor counts as received there.

Pruning needs an idle session with nothing running in the background, because the old `claude` ends with everything it runs. `/toolprune` can also wait in the queue. If it fails there, the conversation says so and the next message goes out anyway. In a paused queue it waits like any message, also after a restart, until the queue is resumed. The same goes for a queue that Cake paused because `claude` crashed or couldn't start, and for one that a direct prompt went past. `/toolprune` itself is never sent to Claude. Once it runs, it can't be edited, moved or removed.

The transcript format is Claude Code's own and undocumented. After a new Claude Code version, check that it still continues a pruned file, against a local stand-in for the API and never a real account.

**After an interruption:**

- _Cake restarts._ A finished turn is settled from the transcript. The last one counts as finished only if the transcript gives a final stop reason or Cake saw it end; otherwise Claude is asked to continue. A message Claude Code never saved is sent again.
- _`claude` crashes._ The turn fails. Cake rereads the transcript and puts any message of the user's that isn't in it back in the queue, because Claude would never see it. The queue pauses, and the message goes out with the user's next one, as after a Stop. If Cake can't read the file at that moment, it says it can't tell whether Claude started, and returns only steering that Claude Code hadn't reported as read.
- _The user presses Stop, or Send now on another message._ A steering message that Claude hadn't read goes back to the queue, which pauses, and waits there as steering. What the user sends next takes it along: Claude gets both in one turn, in their original order. Messages the user queued themselves stay behind. Claude Code's list of cancelled messages can name one that Claude read at that very moment, so the transcript decides. It does too when `claude` doesn't answer the Stop within five seconds and Cake ends it. Claude Code ignores a second message with an ID it already got, so Cake gives the message a new one and notes which message it stands for (`givenAgain` in `store.ts`).
- _`claude` or Cake ends while something runs in the background after a turn._ That work is lost, and Claude Code would only mention it with the next message. While such work runs, Cake's restart journal says so (`background` in `RuntimeRecoveryStorage`). After a crash, or when Cake starts again, the session counts as failed and unread, the conversation says that the command was lost, and the chat that delegated the session gets a failed report, which wakes it. Cake runs nothing again by itself. The next message clears it.
- _`claude` can't start._ The user's queued messages stay queued and the queue pauses. A message typed just now stays in the composer.
- _Any of these happens to a message from another session._ It fails at once and is never sent later. Its sender is told, because nobody there can see the queue or resume it. Messages from other sessions don't pause the queue by themselves.
- _The user changed the queue before a restart._ Cake's restart journal follows every edit, move and removal, so the queue comes back as the user last saw it. This is shared code (`journalQueue` in `src/services/integrations/session.ts`) and works for every integration that supports `recover`.
- _The transcript is damaged, has an unknown format, or is gone._ The conversation says so. Cake then sends nothing by itself after a restart, because it can't tell what Claude already did: unsent messages wait in a paused queue, and other sessions are told that theirs failed.
- _A Cake tool call has no row._ Cake refuses commands that would show something, and tells Claude why. Other commands still run.

**Limits:**

- Claude Code deletes conversations after 30 days without use, unless `cleanupPeriodDays` in its settings is higher. Cake then says that the conversation is gone. A permanent chat shows its saved messages instead, and starts a new session for the next message.
- `/clear` and similar commands are refused, because they would move Claude to a different conversation than the one Cake shows.
- Pruning ends the running `claude`, and with it any shell command that Claude left running, such as a development server.
- Once Claude Code deletes the original of a pruned session, Cake shows only the messages from before the prune, without their tool activity. A copy (fork) from after a prune also starts with only those messages.
- Cost is Claude Code's estimate, not a bill.
- The prompt cache countdown uses the lifetime Anthropic reports with each reply: 1 hour on a plan, or 5 minutes when Claude Code chooses that. After a restart it doesn't know that the model was changed without a new message.
- Fast mode, plan mode and importing past sessions are not supported.

**Plan usage.** Claude Code answers `/usage` by itself: its reply has no turn, no tokens and no cost. Cake starts a short, unsaved session for it, as it does for the model list, and reads only the reply's structured `usage_report`. The SDK marks that field experimental. If it is missing or has changed, usage is unavailable; Cake never reads the text instead. It sends nothing if `/usage` isn't Claude Code's own command, because a skill by that name would go to a model. See [Plan usage](#plan-usage).

**Token usage.** Read from the transcripts that Claude Code saves. See [Token usage](#token-usage).

**Where it lives:** `src/services/integrations/builtin/claude/`.

| File                                      | What it does                                                                                                      |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `program.ts`                              | Finds `claude`, checks its version, and decides what environment and account it uses                              |
| `claude.ts`                               | Starts it, and reads its models, commands and account                                                             |
| `session.ts`                              | Runs one session: Claude Code lifecycle, turns, steering, pruning, stop and recovery (uses shared `SessionQueue`) |
| `conversation.ts`                         | Turns Claude's messages into Cake's rows, live and saved                                                          |
| `context.ts`                              | Lists what Claude has in its context, with sizes, for the Context dialog                                          |
| `native.ts`, `history.ts`                 | Read transcript files without starting anything                                                                   |
| `prune.ts`                                | Writes the dialogue of a session to a new one without tool activity                                               |
| `plan-usage.ts`                           | Turns the report of `/usage` into limits                                                                          |
| `token-usage.ts`                          | Names the sessions whose tokens count, and has the price of each Claude model                                     |
| `input.ts`, `instructions.ts`, `tools.ts` | What Claude receives: messages, the system prompt and Cake's tools                                                |
| `skills.ts`, `skill-plugins.ts`           | Report the skills that ran, and pass Claude Code the ones it doesn't find itself                                  |
| `store.ts`                                | Saves usage and an instructions fingerprint in the private directory, never conversation text                     |

**Testing it.** Never run the real `claude` in a test. `installFakeClaude` in `tests/helpers/fakeClaude.ts` installs `tests/fixtures/fake-claude.ts`, which speaks the real SDK's protocol and writes real-looking transcripts. It names itself with `CAKE_CLAUDE_EXECUTABLE`, so an installed `claude` is never found. `tests/setup.ts` and the Electron setup point that variable at a missing file, so a test that forgets the fake can't reach the real program either.

**Trying it against the real `claude`.** Always start it through `scripts/guarded-claude`, by hand as well as from Cake. Commands such as `/advisor opus` save to the user's `~/.claude/settings.json`, and an instruction not to write there doesn't stop them.

```sh
scripts/guarded-claude -p "/advisor opus" --no-session-persistence

# An isolated Cake whose Claude integration uses it. It stays hidden, in temporary state.
CAKE_CLAUDE_EXECUTABLE="$PWD/scripts/guarded-claude" pnpm electron:run electron-vite dev
```

It runs the installed `claude` with the user's sign-in, inside a macOS sandbox that refuses writes to `settings.json`, `CLAUDE.md`, `skills`, `commands`, `agents` and `rules` in `~/.claude`.

- A refused command can still report success: `/advisor opus` answers "Advisor set". Run with `--debug-file <path>` to see the `EPERM`.
- Everything else is still the user's: transcripts go to `~/.claude/projects`, and `~/.claude.json` and `plugins` stay writable. Pass `--no-session-persistence` when the transcript doesn't matter, and don't run `/logout`, `claude mcp add` or plugin commands.
- `ps` and Claude Code's own sandbox don't work inside it.
- Model turns use the user's plan. Keep them to the minimum.

A separate `CLAUDE_CONFIG_DIR` isolates all of these files, but it is signed out: on macOS, Claude Code [ties the sign-in to the directory](https://code.claude.com/docs/en/authentication#credential-management). Use a temporary one for checks that need no account, such as `claude plugin disable`. Don't sign in there or copy credentials into it.

## Local Codex

**Codex** (`cake.codex`) runs Project Sessions on the user's local `codex app-server` over stdio. It is separate from Pi’s `openai-codex` provider. Turn it on in **Settings → Integrations** and select Codex in a new session, preset or `models.list`. It uses [the same program and sign-in as plan usage](#codex), not Pi's credentials. If signed out, run `codex login`. Updating the CLI or ChatGPT may be necessary: the minimum is 0.180.0 (including alpha). The experimental v2 protocol was verified with 0.180.0-alpha.5.1. To compare another release, run `codex app-server generate-json-schema --experimental --out <empty directory>` with an empty `CODEX_HOME`.

- **Selection.** `model/list` supplies the models, image input and effort choices. The command sandbox defaults to `danger-full-access` with no approval prompts. Choose `workspace-write` or `read-only` to restrict Codex commands. This does not restrict Cake tools or other MCP servers. A read-only request always gets the read-only sandbox. There is no general per-command veto with full access, so permanent chats requiring that safeguard are refused.
- **Session.** Cake starts a persistent thread on first send, passes its instructions as developer instructions, and exposes only the session’s granted tools as dynamic functions. A call must match the active thread and turn. The native call ID anchors the Cake tool row. Codex owns its own settings and conversations. A Cake thread appears in Codex’s default local thread list (source `vscode` on the tested version), so other Codex clients can show it too. Outside Cake they don't have its tools. Do not run the same thread in two clients at once.
- **Delivery.** `SessionQueue` owns waiting messages. Steering goes to `turn/steer` with the expected native turn ID. Stop requests `turn/interrupt`. Cake saves input IDs before dispatch, so a crash between dispatch and the first saved native item cannot cause a duplicate send.
- **Restart.** A turn that Codex had not finished when Cake restarted goes on in the same thread. Cake resumes the thread and sends a new `turn/start` that contains only a request to continue, in `<cake_context>`. The new native turn settles the original turn IDs, including steering that Codex had read. The user's message isn't sent again, and the request never shows as a row: the receipts file notes which messages it `continues`. Queued messages follow in their order.
  - A turn that Codex saved as completed or failed is settled like that. Codex reports one that it was still working on as interrupted.
  - A turn isn't continued if the user stopped it or the queue was paused. The receipts file notes a Stop at once (`stopped`), in case Cake closes before Codex has answered it.
  - If the saved thread doesn't have the message, the turn fails and says that the message wasn't sent again, because nobody can tell whether Codex got it. This includes an interrupted `/compact`.
  - If the thread can't be resumed, the turn fails with the reason, and the user's queued messages wait in a paused queue. If its history can't be read, the session can't open and recovery reports why.
- **History.** `thread/turns/list` with full items reconstructs the same rows as the live notifications. The private integration directory holds delivery IDs, markdown flags and token counts, not messages or images. History needs the program and sign-in, including after a restart. Unknown items are skipped. Only reasoning summaries are displayed. The context gauge uses the last request and model window; totals come from Codex, not a cost estimate. `/compact` uses `thread/compact/start`; custom instructions and Tool Prune aren't supported.
- **Images.** The native image-generation tool’s result appears outside the collapsed log. Click to enlarge; the caption gives the original path when Codex saved it. Cake uses inline pixels, asks `thread/images/read` for stored images, or reads a saved file under Codex’s generated-images directory. A failure or image limit is shown even if the assistant goes on to reply. An unavailable original is never regenerated automatically.

Offline tests use `tests/fixtures/fake-codex.ts` for both the integration and plan usage. A real session uses the user's plan and creates a real thread, even from an isolated Cake profile.

## Antigravity

The built-in Antigravity integration (`cake.antigravity`) runs Project Sessions on the `agy` CLI the user already installed, speaking Google's official ACP (Agent Client Protocol) over stdio (`agy acp`). The user's own Google sign-in, settings, rules, skills and MCP servers apply.

**Turning it on.** Switch on **Antigravity** in **Settings → Integrations**. The row then shows the plan and account in use, such as `Google AI Pro · ada@example.com`, or what is wrong and what to do:

| Problem                | What the row says to do                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- |
| `agy` is missing       | Install Antigravity CLI.                                                                                       |
| It is older than 1.5.1 | Run `agy update` in Terminal.                                                                                  |
| It is signed out       | Run `agy login` in Terminal. Cake has no Antigravity sign-in of its own and stores no Antigravity credentials. |

Cake looks for `agy` on `PATH`, then in `~/.local/bin`. To use one exact program, set `CAKE_ANTIGRAVITY_EXECUTABLE` to its path.

**Environment.** Ambient `GEMINI_API_KEY`, `GOOGLE_API_KEY` and Google Cloud variables are removed before starting `agy acp` so they never override the user's Google account sign-in. `AGY_CLI_DISABLE_AUTO_UPDATE=true`, `BROWSER=false` and `SSH_CONNECTION` keep background probes and signed-out checks from popping open a browser window or self-updating mid-session.

**Models and thinking levels.** Antigravity reports thinking levels (`thought_level`) per model via ACP `configOptions`. When reading the catalog, Cake opens a disposable session, checks each model's available thinking levels, and deletes the disposable session immediately. Thinking levels appear as the session's **Effort** option.

**Tools, permissions and questions.** Sessions run with full access: non-question `session/request_permission` calls are approved automatically, while `interaction_*` permission questions and `elicitation/create` (`ask_question`) forms route to Cake's question card (`interview.open`). Cake exposes its own tools (`cake`) over a per-session loopback Streamable HTTP MCP server (`mcpCapabilities.http: true`), marked eager via `_meta.antigravity.eagerMcpServers` on `agy` 1.5.26+, and appends Cake instructions via `_meta.antigravity.systemPrompt.append`.

**Steering, Stop and crashes.** Steering is another `session/prompt` during the running turn. `agy` doesn't report when the model reads it, so the message shows as sent. Its answer to that prompt doesn't prove it either.

- When a turn is stopped or `agy` crashes, Cake reads `transcript_full.jsonl` after the process has ended. A message that isn't in it was never read. It waits in the queue as steering, and Antigravity gets it in one prompt with what the user sends next, in the original order.
- This relies on `agy` writing a message to its transcript when the model reads it. That is not documented. Check it after a new `agy` version.
- If the transcript is missing, damaged, or lacks a message that Antigravity visibly answered, Cake can't tell what was read. It keeps the message waiting and says so in the conversation, so the user can remove it. It never drops it.
- An unread message from another session fails, and its sender is told.

**Steering that comes too late for a turn that ends normally.** `agy` still runs then, and nobody has verified when it writes a message to its transcript, so a missing one isn't proof. `#sortSteering` in `session.ts` decides, in this order:

1. The message is in the transcript, or `agy` worked on it after the other turn had ended: it was read, and is never sent again. If `agy` saves messages on arrival, an unread one looks read here and is lost.
2. `agy` reported no work after the message arrived, or its last step in the transcript is exactly the reply that had begun before: it was not read. It goes out at once as the next turn, ahead of the queue, together with other unread ones.
3. Otherwise Cake waits up to a second for the transcript. If the message still isn't there, nobody can tell. It waits in the queue, which pauses, and the conversation says so. Steering that came after it waits too, so that nothing overtakes it. If another session sent it, that session is told.

**Plan usage.** Cake runs `agy usage --json`, which makes no model call and needs 1.5.22 or later. It reports the share left, and Cake shows the share used. The command ignores a custom `GEMINI_HOME` (checked with 1.6.4: with an empty one it still answered for the account in `~/.gemini`). Cake shows nothing for such a setup, because the numbers could be another account's. `/usage` over ACP has no documented format, so Cake doesn't use it. See [Plan usage](#plan-usage).

**Where it lives:** `src/services/integrations/builtin/antigravity/`.

| File                                      | What it does                                                                                                                |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `program.ts`                              | Finds `agy`, checks its version, builds the clean environment and formats the account label                                 |
| `acp.ts`                                  | NDJSON JSON-RPC 2.0 ACP client over `agy acp` stdio                                                                         |
| `antigravity.ts`                          | Starts `agy acp`, probes models/effort/commands, and builds the catalog                                                     |
| `session.ts`                              | Runs one session: ACP lifecycle, turns, steering, stop, live model/effort changes and recovery (uses shared `SessionQueue`) |
| `conversation.ts`, `edit-diff.ts`         | Turns ACP updates and saved transcripts into Cake rows with pre-edit unified diffs                                          |
| `native.ts`, `history.ts`, `outcome.ts`   | Read `transcript_full.jsonl` / `transcript.jsonl` offline and inspect SQLite turn outcomes                                  |
| `input.ts`, `instructions.ts`, `tools.ts` | Encodes messages/attachments, builds instructions, serves Cake HTTP MCP and interview cards                                 |
| `plan-usage.ts`                           | Turns the answer of `agy usage --json` into limits                                                                          |
| `store.ts`, `snapshot.ts`                 | Saves usage, turn receipts and instructions fingerprint in the private directory                                            |

**Testing it.** Never run the real `agy` in a test. `installFakeAgy` in `tests/helpers/fakeAgy.ts` installs `tests/fixtures/fake-agy.ts`, which speaks `agy acp` JSON-RPC 2.0 over stdio and writes real-looking `transcript_full.jsonl` files and SQLite trajectory databases. It names itself with `CAKE_ANTIGRAVITY_EXECUTABLE`, and `tests/setup.ts` and the Electron setup point that variable at `/nowhere/agy`, so a test that forgets the fake can never reach the real program or logged-in account.

## Image models

`images.generate` makes an image for any session or permanent chat, whichever integration runs it. The models come from integrations, as voices do, and form one list: **Settings → Images** and `settings.providers.list {"type":"image"}` show it.

| Integration | Image models                                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------- |
| Pi          | Those of its providers, such as OpenRouter. Each image is billed there.                                           |
| Codex       | The image generation of the installed Codex, on the user's ChatGPT plan. Not with an API key.                     |
| Claude      | None.                                                                                                             |
| Antigravity | None. Its agent has a `generate_image` tool, but the CLI offers no way to make an image apart from an agent turn. |

**An integration takes part by supplying `images`** (`IntegrationImages` in `src/integration-sdk.ts`): `list` and `generate`. One without an agent exports a `CakeImageIntegration`. The [guide for authors](../../src/services/agent/skills/create-integration/images.md) has an example. `imageSources` in `IntegrationRegistry` holds those that are on, so an integration that is off offers nothing.

**Cake decides which one** in `src/domain/images/generateImage.ts`: the model in the call, else the user's Preferred image model, else Pi. If that one can't make the image, the agent gets the reason and the names of the others. Cake never changes to another integration and never repeats a request, because each can cost something. It stops a request after 4.5 minutes.

**The image is saved** in `state/generated-images` under Cake home, readable only by the user. It belongs to no checkout, so it still shows after a restart and after its session's worktree is gone. Cake never deletes it.

**Codex makes one image and nothing else** (`builtin/codex/image-generation.ts`). Cake starts it in a thread that is never saved, with no environment, a read-only sandbox, no approvals, no Cake tools, no project instructions, and the user's MCP servers and notify program off. It ends Codex at the first result, or as soon as Codex starts anything else. Three things stay outside Cake's control: Codex adds the user's global `AGENTS.md` to the request, keeps its own copy of the image in `~/.codex/generated_images`, and may itself repeat a request that failed with a server error.

## Plan usage

**Plan usage** in the left toolbar shows how much of each limit is used and when it resets. It opens the same view on desktop, in the browser app and on a phone.

**Only official channels.** People have been banned for reading usage through unofficial ones. Cake never reads or passes on a sign-in token for this, and calls no usage endpoint itself. It asks the provider's own program:

| Provider    | Source                                                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Claude      | `/usage` in the user's Claude Code                                                                                                        |
| Antigravity | `agy usage --json`                                                                                                                        |
| Codex       | `account/read` and `account/rateLimits/read` of [`codex app-server`](https://developers.openai.com/codex/app-server), see [below](#codex) |

- **Cake reads when the user opens the view or refreshes it, or when an agent asks**, never in the background. For two minutes every window and agent gets the same answer, also when it was a failure. Only the user's refresh asks sooner. The view says how old the answer is.
- **The page is drawn before the answers.** Each window remembers the agents and the names of their limits from last time, never numbers or accounts, so that every bar has its place before it fills.
- **Each provider answers on its own.** A slow one doesn't hold up another, a chat or a session. After 90 seconds Cake gives up and stops the program.
- **Nothing is guessed.** A failed read replaces the old numbers with the reason. An integration that is off, Claude with an API key and a plan without limits show nothing.

**Agents** read every plan at once with `models.plan-usage`, in sessions, permanent chats and automations. It gives them the same answers as the view, with the reason when a plan is unavailable, but never whose account it is.

An integration takes part by supplying `planUsage()`. It returns the limits, `undefined` when no plan applies, or throws a short reason. `PlanUsages` in `src/services/integrations/PlanUsages.ts` keeps the recent answers.

To check the real numbers, use `scripts/guarded-claude` in an isolated Cake, once. Compare with `/usage` in Claude Code and `agy usage`.

### Token usage

The **Token usage** tab of the same view shows where the user's tokens went today, or in the last 7 or 30 days: by project, by kind of chat and by model. Choosing a row narrows the view to it.

- **The cost is an estimate** at public API prices, not what the user paid. A model without a known price shows its tokens and "Cost unknown". It never counts as zero.
- **Nothing is saved.** Cake adds up the transcripts of Pi and Claude Code each time. It does so only when the user opens **Token usage**, picks a period or refreshes, or when an agent runs `models.token-usage`. One answer serves every breakdown, and is reused for two minutes.
- **A separate process reads the files**, because they can be more than a gigabyte. Closing the view ends it. It returns numbers, models, IDs, times and folders, never text of a conversation.
- **A kind is what a session was created as**, even if the user takes it over later. It comes from Cake's records of chats, delegations, subagents and automations.
- **Periods.** Today starts at midnight on this computer. The others end now.

**Cost per message.** The same view shows what a message typically costs by the size of its context, and what that cost is made of. It follows the period and the filters. `messageCosts` in `src/utils/message-costs.ts` works out the numbers; the integrations report the messages.

- A step is one response of the model. Its context is new input, cache writes and cache reads.
- A message is everything from one prompt until the next, also when another agent sent it. Tool results, Claude Code's own notes, messages sent during a reply and Cake's request to go on after a restart don't start one. The context, model and hour of its first step decide where it counts.
- Compactions, Claude Code's own subagents and messages with an unknown price are left out. A subagent has messages of its own.
- The first message of a session is counted apart. So is one with an expired cache: a step after a break longer than the cache lasts, with a context at least 80% as large as the one before, that lost cached text worth more than half of its context. A compaction, a prune or another model rules that out. Anthropic reports how long a cache lasts; for OpenAI it is taken as 30 minutes.

**Each response counts once.** Forks and resumed sessions begin with a copy of earlier history:

| Transcripts | How a copy is recognized                                                                                                                                             |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pi          | It has the same response ID, or it is older than the session that it is in                                                                                           |
| Claude Code | It has the same message ID as one in an older file. A response also has several lines in its own file, with a growing count of output tokens; the highest one counts |

Claude Code keeps the requests of a compaction in a separate record beside the transcript (`subagents/model-calls/calls.jsonl.record`). They count too, for the session that was compacted.

**Claude prices** are in `src/services/integrations/builtin/claude/token-usage.ts`, because Claude Code saves no cost. Add a line there for each new model. Cache writes for 5 minutes and for 1 hour have different prices. Pi saves a cost with each response, and 0 when it knows no price.

**What is missing:**

- Claude Code sessions from outside Cake. Pi sessions from a terminal do count, because Cake lists them too.
- Small background requests such as titles, which nobody saves.
- Permanent chats from before 24 December 2026, which are in an old database.
- Claude Code sessions that it has deleted, by default after 30 days without use.
- Sessions of an integration without `tokenUsage()`, one that is turned off, and one that failed. The view names each with the reason.

An integration takes part by supplying `tokenUsage()`. It returns a row for each session and model, and optionally the messages that began in it. Without those, the view says that its messages are not included. `readTokenUsage` in `src/domain/model-preferences/token-usage.ts` finds the project and kind of each row, and `TokenUsagesLive` lets one scan run at a time.

### Plan limits

Messages and automations can wait until a plan runs out or is back. Cake learns this from the user's own requests and never polls for it:

- **Claude** sends `rate_limit_event` with an answer, and refuses with a `rate_limit` error.
- **ChatGPT** through Pi refuses with a text that says in how many minutes to try again. It names no plan limit before that.
- **A limit reached outside Cake** is unknown to it. Setting a trigger for a reset therefore reads plan usage once, as an agent could.

The reset time comes with the limit. `PlanLimits` in `src/services/plan-limits/PlanLimits.ts` keeps it across restarts. Several limits can be used up at once, and the plan is back when all of them have reset. If the provider still refuses after that, Cake sends the due message again after 2, 5 and 15 minutes, and the list says so. After that it waits until the plan answers any request.

An integration takes part by setting `reportsPlanLimits` and sending a `plan-limit` event from its session. When the limit ends a turn, its `settled` event also has `refusedByPlan: true`, because other chats can be refused at the same time. `own-turn-ended` has it too, for a turn that the agent took by itself. The chat that delegated the session is then told that the limit stopped it. Cake sends a scheduled message again only if its own turn was refused. Antigravity doesn't, so its plan can't be chosen.

### Codex

The Codex program reports plan usage with its own sign-in. The view shows one Codex row when the integration is on or Pi is signed in to its Codex provider. `readCodexUsage` in `src/services/integrations/codex-usage.ts` does the read:

- **Program.** Cake looks for `codex` on `PATH`, then in `~/.local/bin`, then in the ChatGPT app (`Contents/Resources/codex-cli/bin/codex`). OpenAI doesn't document that last place, so an update can move it. To use one exact program, set `CAKE_CODEX_EXECUTABLE` to its path.
- **One read, one process.** Cake starts it, asks both questions and closes its input. It stops what is left of the process group. After 30 seconds without an answer it gives up. It starts no conversation and changes no setting. Codex can renew its own sign-in, as it always does.
- **Whose numbers.** Codex and Pi sign in separately, so these can be two accounts. The view names Codex's account and says so. Cake can't compare them: Pi gives out its account only together with the sign-in token, which Cake must not read for this.
- **When it can't tell**, the view says why and [links to OpenAI's page](https://developers.openai.com/siwc/ui-ux-guidelines). The reason is always in Cake's words, because Codex's own can name the account.

**Testing it.** Never run the real `codex` in a test. `installFakeCodex` in `tests/helpers/fakeCodex.ts` installs `tests/fixtures/fake-codex.ts`. After a Codex update, compare it with `codex app-server generate-ts --out <folder>`, run with an empty `CODEX_HOME`.

## Install a trusted integration

In Cake, ask for `cake:create-integration` or run `/skill:cake:create-integration`. The built-in skill includes the current SDK, runnable examples, and offline build and verification instructions. It does not require a Cake checkout.

An integration runs inside the Cake backend, **not in a sandbox**. Review the code before approving it. It has the same file, network and credential access as the backend.

Global Cake Chat and each permanent Project Chat run on ordinary sessions of any integration, chosen by their model. The chat keeps its ID while its sessions change; see [permanent chats](../architecture/cake-storage.md#running-a-permanent-chat-on-ordinary-sessions). Their side chats and context forks use [the integration's fork](#fork-a-session), or start from chat memory without one. Delegated tasks can also select any installed integration and default to Pi when none is specified.

To make an integration the default for new sessions, save a Model Preset with that integration in **Settings → Models** and choose **Set default** (or update `models.defaultPreset` with `settings.update`). New Project Sessions and `sessions.create` without a model then start on that preset's integration and model. The choice survives a restart. **Use as default** in the model picker, or `models.temporaryDefaults`, does the same for a limited time, over the permanent default.

Cake never replaces an unusable default, because another model or provider can change who gets billed. Before it creates a session, Cake asks the integration: `models.validate` decides when it exists; otherwise `models.catalog` must list the model as available. `sessions.create` and child sessions ask before reserving a worktree or report. If the integration is off or missing, or refuses the model, the launch fails and names the preset and the reason. An open draft shows the same reason with Send disabled until the default works again or the user chooses a model. It never adopts a different default on its own. Throw a short, plain reason from `validate`: users see it as written.

These places cannot use an integration default. Settings and each surface say so:

- Global Chat and Project Chats use the next default that runs on Pi: the newest temporary one, else the permanent one, else the first Pi preset. A Side Chat of an integration session does too. Without a Pi preset they ask for a model.
- New automations start with no model selected.
- Project icon generation disables **Default model**.
- **Subagent default model** and the merge queue model, set to **Default preset**, follow the integration.

**Choosing an integration for a new session.** Until the first message is sent, the model picker lists Pi's models and every turned-on integration's together, under **All**. The **Integration** selector narrows the list; the session's integration changes only when the user picks a model or preset. Each integration's **Default model** leaves the model to the integration.

**Naming an integration in a message.** Typing `#` in any composer, or choosing **Insert model reference**, opens the model picker with Pi's models followed by one section for each integration that is turned on. Search matches the integration's name, its ID and its models. This also works in Global Chat and Project Chats: a reference changes nothing about the chat itself, so it does not have to be a Pi model.

1. The user picks Harbor Deep and sets Effort to high. The composer inserts a chip that reads "Harbor · harbor-deep · high".
2. The message holds `<cake-model>{"integration":"harbor","provider":"fixture","modelId":"harbor-deep","options":{"effort":"high"},…}</cake-model>`. Drafts, queues and history store that text, so nothing is lost on the way.
3. If the user asked for a session, the agent passes the JSON to `sessions.create` unchanged. Cake checks it with the integration, as above, and starts it or explains why not.

Without a reference, an agent finds integrations with `models.list` and their models with `models.list {"integration": "harbor"}`. Account labels are left out of both.

**Credentials in options.** Message text reaches transcripts and model providers. Mark an option that holds a credential with `secret: true`. Cake then masks its field, leaves it out of the `#` picker and of agent results, and never sends its `default` out of the backend. A reference to a preset that sets one lists its ID in `withheldOptions`, and launching reads the value from the preset. If the preset has changed or is gone, the launch fails, because another credential could mean another account. A text option without `secret` is treated the same way if its ID or label looks like a credential, such as `apiKey`; set `secret: false` if it is not one.

Titles, labels, worktree names, prompt cleanup and to-do updates use the separate Utility model, which is always a Pi model.

Write one standalone `.ts` module that default-exports a `CakeIntegration`. The [public SDK](../../src/integration-sdk.ts) is type-only. Use `import type { CakeIntegration } from "cake/integration-sdk"` where the Cake package is available, or copy that standalone contract into your project for local type checking. The packaged app includes `src/integration-sdk.ts`. Use `node:` specifiers for runtime imports; bundle other dependencies into your file before installing. Cake does not run package installers or resolve project-relative modules.

- Choose a permanent ID matching `[a-z][a-z0-9._-]{0,127}`. `pi` is reserved. Reusing an ID grants access to that integration's existing sessions.
- Export a static `id`, `name`, optional [`icon`](#icons) and `capabilities`, and an `open` method. Keep module initialization free of side effects: Cake loads descriptors on startup. Connect only on demand; never authenticate, fetch a catalog, read a transcript, or start a session at import time.
- A cloud agent declares `capabilities.remoteWorkspace: true` (implied by implementing `workspace()`). Its sessions stay under their Project but never get a local worktree, host-local paths, or local git, changes, Terminal and VS Code controls; the composer shows a read-only cloud workspace badge instead.
- If each session has its own web page, report it as [`webUrl`](#link-to-the-sessions-web-page). The cloud badge then opens it.
- Report short live statuses through `extensionUi.statuses` and `extension-ui` status events; omit `text` to clear one. They share one line above the composer. Prefix keys with your ID or name (`acme.env`): Cake shows `env` on the line and the full key and value in its tooltip.
- Own the native transcript and treat `nativeRef` as the reference to it. Implement only supported optional capabilities. Close session resources in `close` and integration resources in `dispose`. Cake closes a session as soon as its last turn ends and no pane shows it, and opens it again for the next message. It waits up to 10 seconds for `close` to resolve before it reopens the same session, so finish saving there.
- Keep local state (for example an OIDC token cache) in the private directory Cake provides. Implement `initialize({ dataDir })`: Cake calls it once per loaded instance, after import and before registration, on install, on every start and on update. `dataDir` is `state/integration-data/<id>` under Cake home, created with mode `0700`. `OpenSessionRequest.dataDir` and the `create` request carry the same path. Cake keeps the directory across updates and removal. A throwing `initialize` cancels the install or update.

A permanent chat can launch a private worker on another integration. For example, `subagents.start` with `{"task":"Check the build log","model":"Report review"}` uses the named preset, even when Pi has a model with the same provider and ID. Omit `model` to follow **Settings → Cake Chat → Subagent default model**. The initial setting inherits the parent's model. Choose a preset or a specific model for a different integration. The result resumes the calling chat by default; the chat itself does not switch integrations. Removing the selected integration does not redirect the work to Pi.

For [rich activity](../../src/services/agent/skills/create-integration/rich.md), supply ordered `IntegrationSnapshot.parts` and use `part-updated` with a consistent ID for a running and completed action. Parts replace the text-only display; they do not append to it. Keep author-visible reasoning summaries, tool outputs and diffs in native history. Supply `turnId` on user text, including the empty text row of a message that has only attachments (Cake then replaces its own “sending” row by ID; without it, it can match only new rows with the same text), `responseToTurnIds` on replies, and mark complete only when final. An admission receipt alone cannot settle an interrupted reply. Cake-owned interview, artifact, and Pi extension companion controls are not plugin display actions: Cake drops those fields from supplied parts.

## Questions, HTML visuals and widgets

An integration with `capabilities.tools` can do these through Cake's `cake` tool. The skill's [interactive guide](../../src/services/agent/skills/create-integration/interactive.md) has the code.

1. **The integration names its row.** It shows a running `tool` part, then calls `tool.call(input, { callId, signal })` with that part's `id`.
2. **Cake publishes and remembers.** When Cake asks the question or saves the artifact, it records the card under that `callId` in `state/session-cards`. The record holds the question and answer, or a pointer to the exact artifact revision. It never holds conversation text.
3. **Cake joins them on display.** Live events, snapshots, cold previews and forks all match records to rows by ID. A row that merely claims a card has no record, so nothing appears. A fork gets only the cards shown up to the forked message. Cake reads older pages to find that message, and copies none if it can't.

For example, `html.present` called with `callId: "tool-7"` shows the visual on row `tool-7`, and shows it there again after a restart. Startup cleanup keeps every artifact these sessions link. Deleting the session deletes its card record, even a damaged one.

A `callId` names one call for good, in the session and its forks. **Repeating a call with the same `callId`, such as after a reconnect, runs it again.** Cake doesn't replay the earlier result. For example, a redelivered `sessions.create` makes a second session, and a redelivered question is asked again. Integrations whose provider redelivers calls should save results and return the saved one. Cake refuses a repeat only while the first is still running.

**A message from another Cake session** reaches your agent inside Cake's envelope. Store and show that text unchanged. Cake reads the envelope to name the sender on the row, for `messages` and for supplied `parts`.

**What Cake sends by itself keeps its source the same way.** A subagent's report reaches your agent as an ordinary input. Before Cake submits it, Cake records under its `turnId` which subagent it is from. The user row with that `turnId` then shows the report card: formatted, titled with the subagent's task and linked to it. Messages from a running subagent or an artifact, and Workboard deliveries, work alike.

- **Return the `turnId` you were given** on user rows, also after a restart. If your agent stores only its own message IDs, derive the one from the other, as the Claude integration does. Without it the row looks like something the user typed.
- **A row cannot claim a source.** Cake drops `subagentReport` and `agentSource` from supplied parts, and never recognizes a report by its words. A user who pastes a report sees their own message.
- **A fork keeps the sources** if its copied rows still have the original `turnId`.

Two things have no card yet. Reports delivered as a batch show as a collapsed "Cake · reference notifications" note. Reports delivered along with a user's message are not shown. Pi sessions show both as cards.

**If the card record can't be read**, the conversation still opens and previews, with a warning in place of its cards. New cards work until the session closes, but aren't saved, because Cake never overwrites a damaged record. Artifact cleanup stops until the file is repaired or the session is deleted, so nothing is lost by mistake.

**A permanent chat works the same way.** The card belongs to the ordinary session the chat runs on at that moment. When the chat moves to a new session, its earlier messages still show their cards, because each session keeps its own. `tests/integration/permanent-chat-sessions.test.ts` covers this on Pi and Claude.

`tool.execute(input, signal)` keeps working for older integrations. It returns data only: no card, no images and no widget building. For example, `html.present` saves the artifact and returns `shown: false` with a notice that the user did not see it.

**Widgets are written by the session's own agent, unless the user names a model.** `widgets.present` takes the source, compiles it, renders it in the sandbox and returns a screenshot with a candidate ID. Nothing is visible to the user until the agent calls `widgets.present` with `{"accept": "<candidate>"}`. `artifacts.replace` revises source the same way. Cake removes Pi's widget specialist from these tools before the session starts, so there is no fallback to a Pi model. If the session's model cannot see images, the call fails and says so. Candidates live in memory and disappear when the session closes.

**A named model builds in a private session of its own integration.** `widgets.present`, `html.present` and `artifacts.replace` take `model`, in the form of `sessions.create`, and a brief instead of source. This is the only way across integrations, and Cake never takes it by itself.

1. **Cake checks the choice first** (`requireBuilder` in `src/domain/subagents/widgetBuilds.ts`). The integration must be on, offer the model, accept images and declare `capabilities.onlyHostTools`. Otherwise nothing starts.
2. **The builder gets one prompt and three tools.** `OpenSessionRequest.onlyHostTools` says that `host.tools` is all it may use. Those are `read`, `write` and `edit` on the widget's files, which exist only in memory. The prompt has Cake's widget rules, and the first message the brief and data. Conversation, instructions and files stay out.
3. **Cake compiles, takes the picture and sends it back.** The model accepts it or changes its files, at most twice, as in the review of Pi's specialist (`src/domain/widgets/widgetGenerationReview.ts`).
4. **The build is a background handle,** like a memory lookup. The call waits 4 minutes and then answers `building`, because Cake ends a call after 5. The finished widget is shown on the call's row, and a report wakes the chat. Stopping the turn while the call waits stops the build. A restart reports an unfinished build and never repeats it, because that would be paid twice.
5. **The artifact keeps `payload.builder`,** which Cake shows as "Built with GPT-5.5 (Codex)". A later revision by someone else removes it.

| Integration | `onlyHostTools`   | How it keeps the promise                                                                                                                                                                                                                                             |
| ----------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pi          | Yes               | Only the given tools are active; no extensions, skills or instruction files                                                                                                                                                                                          |
| Claude      | Yes               | Claude Code starts without its own tools, instruction files, MCP servers, skills and hooks. The user's other settings apply, because signing in can depend on them. If the administrator has set MCP servers for the computer, which can't be turned off, it refuses |
| Codex       | Yes               | A thread that is not saved, without environments, apps, web access or instructions. Codex reports no token usage to Cake, for these as for its other sessions                                                                                                        |
| Antigravity | No                | `agy` always keeps its own tools                                                                                                                                                                                                                                     |
| Installed   | If it declares it | See the skill's [interactive guide](../../src/services/agent/skills/create-integration/interactive.md#build-widgets-for-other-chats)                                                                                                                                 |

Results from `tool.call` include images, such as that screenshot or `artifacts.preview`. Images from the agent's own tools go in `outputContent`.

`IntegrationSnapshot.commands` lists the agent's slash commands for the composer. Choosing one submits it as ordinary input. `CakeIntegration.commands` lists them before a session exists. Both can include the skills from `host.commandSkills()`, which are the ones Pi offers.

A question waits as long as the user needs. The five-minute limit on Cake commands pauses while a person is deciding; see [headless backend](headless-backend.md). It belongs to the turns that were running when it was asked. Once they have all settled, by any outcome, Cake closes it and the call rejects. Otherwise an answer would be accepted with nobody to read it. One narrow case remains: if the user answers in the same instant the turn ends, `call` keeps the answer on its row, but `execute` has no row, so that answer is lost. Other calls keep running after a normal settlement; only Stop ends them.

Where this lives: the contract is in `src/integration-sdk.ts`, the tools in `src/layers/IntegrationTools.ts`, the row matching in `src/services/integrations/cards.ts`, which turns are running in `src/services/integrations/running-turns.ts`, the saved records in `src/services/storage/SessionCardStorage.ts`, and widget candidates in `src/domain/widgets/authoredWidgets.ts`.

## Link to the session's web page

A cloud agent's sessions often have a page of their own, which people open in a browser or send to a colleague. `IntegrationSnapshot.webUrl` tells Cake its address.

1. **The integration reports it** on any snapshot, for example `webUrl: "https://agents.example.com/sessions/42?team=a"`. That can be the first one or one that comes later, such as when the first message creates the remote session. Sessions from before the integration had this get a link the next time they are opened.
2. **Cake checks and saves it** with the session's own record in `state/session-bindings`, not in the transcript. So it is there after a restart, before the integration has reconnected. A snapshot without `webUrl` keeps the saved one; `webUrl: null` removes it.
3. **The marker becomes a link.** The cloud badge above the composer opens the page in the browser, like any other link in Cake, and a button beside it copies the address. Without a link the badge looks as it always did.

**The address is not trusted.** Cake accepts only `https:` URLs of at most 2,048 characters, without spaces, backslashes or invisible characters. It never rewrites one: the address you copy is exactly what the integration sent. Anything else is ignored, with one warning in the log, and the session goes on. Only sessions with `remoteWorkspace` have this badge, so others show no link.

Where this lives: the contract is in `src/integration-sdk.ts`, the check in `src/contracts/integrations/session-web-url.ts`, saving in `syncWebUrl` in `src/services/integrations/session.ts`, delivery to every window in `src/domain/project-sessions/projectSessionSignals.ts`, and the badge in `src/renderer/components/cloud-workspace-badge.tsx`.

## Sessions that several people use

Some agents run in the cloud, where colleagues can write in the same session. Three optional fields let Cake show that. An integration that sets none of them behaves as before. The skill's [guide for authors](../../src/services/agent/skills/create-integration/shared.md) has the code.

For example, Bob starts a run in a session you have open:

1. **The integration names him.** Bob's message arrives with `sender: { isCurrentUser: false, name: "Bob Lee" }`. Cake shows it on the left under his name. Your own messages look as they always did. The integration decides who "you" are; Cake never compares names.
2. **It reports the run.** The snapshot carries `run: { id, startedBy, participants }`. It sends a new one when someone joins.
3. **You press Stop.** Cake's backend sees that the run includes someone else. It stops nothing and answers with the names, so the window asks "Stop this shared run?".
4. **You confirm.** The window repeats the stop with a confirmation of exactly that run with exactly those people. If Carol joined meanwhile, the confirmation no longer fits and Cake asks again. If the run has ended, nothing is stopped, even if your own next message is running by then.

**Every way to stop goes through the same check:** the Stop button, Escape, Send now, a third Enter, a worker's chat, and Stop in an automation's run history. It sits in the backend because that hears first when someone joins. A run with only you in it has no question and no delay.

**Agents** can't answer a question, so `sessions.abort`, `sessions.send-now`, `subagents.abort` and `automations.cancel-run` fail with the names and a `confirmSharedRun` value to repeat the command with. Releasing a worker (`subagents.close`) or archiving an automation never ends other people's work; it goes on without Cake.

**Names are other people's text.** Cake keeps one short visible line, never treats it as markup, and adds the ID when two people share a name or someone calls themselves "You". `messages.list` and `messages.read` give agents the same `sender`.

Where this lives: the contract is in `src/integration-sdk.ts`, the name rules in `src/contracts/conversations/message-sender.ts`, the check in `src/services/integrations/shared-run.ts` (called from `endRun` in `session.ts`), and the question in `src/renderer/stores/SharedRunPromptStore.ts` and `src/renderer/components/shared-run-dialog.tsx`. `tests/fixtures/shared-integration.ts` plays the colleagues in tests.

## Show what the agent has in its context

The Context dialog lists the instructions, tools, skills and messages that a session sends to the model, with their sizes. Implement `IntegrationSession.contextOutline()` to fill it. Without it, the dialog says that the integration doesn't provide this. Give `tokens` where the agent reports them; Cake estimates the rest from the text. Never start a turn, call a model or change the session for it.

In a permanent chat, this is the "Model context" view beside "Topics". `projectContextInspection` in `src/services/pi/runtime/project-context-inspection.ts` does the same for Pi.

## Fork a session

A fork is a copy of a session that goes on by itself, with everything the original had up to one message. Cake uses it for session forks, and for the side chats and subagent forks of a permanent chat.

| Contract                    | What the integration does                                                               |
| --------------------------- | --------------------------------------------------------------------------------------- |
| `capabilities.fork`         | Says that at least one of the two methods below works                                   |
| `IntegrationSession.fork()` | Copies a session that is open                                                           |
| `IntegrationHistory.fork()` | Copies the saved conversation, also while the original runs, and into another directory |
| `OpenSessionRequest.fork`   | Comes with every open of a copy that must keep its parent's prompt                      |
| `capabilities.readOnly`     | Says that `OpenSessionRequest.readOnly` is obeyed. Pi and Claude both do                |

**Keep the prompt cache.** A provider reuses the parent's cached prompt only for the same integration, model, system prompt and tools. So a copy opened with `fork` gets its parent's exact instructions from `host.resources()` and its parent's Cake tools, whatever Cake would write now. The integration must also keep its own prompt and tool list. What is new for the copy, such as its task or its working directory, belongs in its first message.

**Refuse edits when they run.** `OpenSessionRequest.readOnly` comes with a read-only fork and with every session of a Project Chat. A fork still offers the editing tools, because removing them would change the prompt. Pi blocks `edit` and `write` in a `tool_call` handler. Claude refuses `Edit`, `MultiEdit`, `Write` and `NotebookEdit` in a `PreToolUse` hook. Antigravity answers a request to edit, delete or move a file with its refusal, so it covers only the tools for which `agy` asks permission; it therefore does not declare `capabilities.readOnly`. None of them checks what a shell command does; the prompt or the first message tells the agent not to change files that way.

**Start small.** `OpenSessionRequest.minimalContext` comes with a fresh read-only subagent. `host.resources()` then has all that it needs to know. Leave out what your agent adds by itself, such as instruction files, skills and editing tools, but keep every safeguard. Claude does so. Antigravity gets Cake's short instructions, but `agy` still loads `AGENTS.md`, `GEMINI.md`, skills and its own prompt and tools. Cake does not reduce those.

**Let Cake write the rules.** `OpenSessionRequest.ownRules` comes with the session of a Project Chat [in voice mode](conversation-mode.md#project-chat-in-voice-mode). `host.resources()` then begins with who the agent is and has every rule it needs, so it must come first in the system prompt, without your own rules before it. Tools, skills and instruction files stay. Claude does so.

**Refuse changes for a while.** `OpenSessionRequest.refusal` comes with every session of a permanent chat. It answers with a reason while the agent discusses a to-do that Cake suggested and the user opened, until the user says something. Pi and Claude then run only tools that read, and Antigravity refuses shell commands and file changes. Cake refuses its own operations by itself, except `todos.read`, `messages.read`, the ones that read chat memory or a session, and `sessions.resolve` and `todos.update`, so that the agent can close what is finished.

**Let Cake start the context over.** `OpenSessionRequest.continueElsewhere` comes with every session of a permanent chat. Turn off the agent's own compaction for it, and ask after each step of a reply that has more to do. The answer is true once the model could not hold another step; the user's Active context limit waits for the next message. If the answer is true, settle the turn as complete without another request; Cake finishes the reply in a new session. Pi asks in its turn hook. Claude asks in a `PostToolBatch` hook, which runs when the results of a step are saved but not sent yet. Claude also asks with `exceeded` when Claude Code or the model refused a request as too long. Antigravity does not ask.

**Report the skills that run.** `OpenSessionRequest.skillLoaded` comes with every session of a permanent chat. A skill stays active in the chat until someone closes it, so call this for each one that the user or the agent runs, with the path of its `SKILL.md`, or with its name and text if the text is all you have. Cake finds the ones that the agent opens by itself, with a `read` row or a shell command such as `cat`. Pi needs nothing more, because its session shows a skill that the user runs. Claude reports what its `Skill` tool loads, and reads the text of a skill that the user typed as `/name` from its transcript, because Claude Code sends it nowhere else. Codex adds the text of a `$skill` mention without telling its client, and `agy` runs its slash commands by itself, so those are not listed unless the agent opens the file.

**Pass on Cake's reminder.** `OpenSessionRequest.afterTool` comes with every session of a permanent chat. Tell it the text that each tool gave the model, your own tools included, and add its answer after the result. Cake counts the text and asks the agent to judge again whether a subagent should do the rest. Pi adds the reminder to the result in its `tool_result` hook. Claude returns it as `additionalContext` from the `PostToolBatch` hook. Antigravity never shows it, because `agy acp` lets Cake add nothing to the results of its own tools.

**Stop slow commands.** `OpenSessionRequest.limitShell` comes with every session of a permanent chat and its side chats, where a shell command may run for 30 seconds. Name the shell that runs your agent's commands, and run them in the program that Cake answers with. That program (`src/services/cake-chats/limitedShell.ts`) runs the real shell and watches it. At the limit it ends the command with all its processes, says so in the output and exits with 124. A longer timeout, the background, `&`, `nohup` or `exec` change nothing about that. A command that leaves something running counts as running, so the agent hears how it ended. Cake commands don't run in a shell and may wait as long as they like. No other session has the limit.

- Pi gets the program as its `shellPath`.
- Claude gets it as `CLAUDE_CODE_SHELL`, with the settings that Cake applies after the start, which win over the user's own. Claude Code runs `Bash`, also in the background, and `Monitor` in it, but not hooks or MCP servers. When a command in the background ends, Claude hears only the exit code. So Cake explains the limit when such a command starts (`background` in `IntegrationToolOutput`). Checked with 2.1.358.
- Antigravity ignores `SHELL` and finds `zsh` on `PATH`, so Cake puts a folder with the program first there. That is not documented. Check it after a new `agy` version; 1.6.4 does so. An MCP server that is a `zsh` script finds the program too, but writes to a pipe, not to a terminal, and has no limit (`terminalOnly`).
- An installed integration has the limit only if it uses `limitShell`. Cake can't stop the commands of one that doesn't, or of an agent in the cloud.
- A process that leaves both its parent and its process group gets away, as a daemon does. So does what a tool of an MCP server or of a Pi extension starts without the agent's shell.
- macOS allows no `ps` in a sandbox. If the user turned on Claude Code's sandbox, the program ends only its process group, and it doesn't wait for what a command leaves behind.

**When a fork is not possible,** a permanent chat starts the new session from [chat memory](../architecture/cake-storage.md#permanent-chat-memory) instead: another integration or model, no `fork` or `readOnly`, no saved reply yet, or a copy that failed. `forkChat` in `src/domain/cake-chats/chatForks.ts` decides that and logs the reason.

Cake saves the parent's instructions and the last inherited row in the copy's session binding (`fork` in `SessionBindingStorage`). That way a restarted Cake opens it the same, and inherited rows are marked `originalHistory` rather than shown as the copy's own work.

**Claude's own part of the prompt** stays the same because Claude Code records it in the transcript (`systemPrompt.snapshot`). Its documentation says that recording is still being rolled out and does nothing on Bedrock, Vertex and Foundry. There a fork works, but may pay for its context again.

## Queues, recovery and installation

**Host-managed queues (default).** Declare `capabilities.queue: true` and omit `session.queue` so Cake's integration host (`src/services/integrations/host-queue.ts`) owns the queue for you. Your session only needs to run one turn at a time (plus `submit({ delivery: "steer", ... })` if you also declare `capabilities.steer`). Cake automatically supplies serialization, `queue.edit`, `queue.move`, `queue.remove`, `queue.pause`, `queue.sendNow`, `queue.steer`, direct-prompt overtaking of paused queues, immediate failure of cross-session messages without pausing the user's queue, queued `/toolprune` when `pruneTools` is present, and queued-turn restart recovery when `capabilities.recover` is declared.

_A paused queue._ It holds what already waits and what other sessions and agents send, but not what the user writes. The composer sends that with `skipPausedQueue`: a busy agent gets it as steering, or as its next turn if it can't be steered, and an idle one gets it at once. The order of the queue doesn't change, and it stays paused, also after a restart, until the user resumes it or no message is left in it.

_Stop after this step._ `IntegrationSession.stopAfterStep(stop)` ends the run between two steps. The response that the model is giving and every tool call in it finish and are saved, and the model isn't asked again. `false` takes the request back. While something runs that can end this way, report `stopsAfterStep` in snapshots, as `false` until it is asked for; without it, Cake doesn't offer the choice. When the run ends, settle its turn with `stoppedAfterStep: true`: `aborted` if the request ended it, `complete` if it finished by itself first. Either way the queue pauses if something waits, and the request doesn't reach the next run. Subagents and background commands go on, and their reports reach the agent as they do after a Stop. Pi and Claude Code support this. Codex and Antigravity give Cake no such point between two steps. The host-managed queue can't add one, so your session has to implement it.

_Steering that the agent may not have read._ A Stop or crash can come first, or the message comes during the agent's last words. Only your integration knows. Say so with `read` when you settle a turn. After `aborted` or `failed`:

| `read`                    | What Cake does with the user's message                                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `false`                   | Keeps it waiting above the composer, and submits it again with the same `turnId`, ahead of what the user sends next. Leave it out of snapshots and answer `undefined` from `receipt`. |
| `true`                    | Leaves it in the conversation. It is never sent again.                                                                                                                                |
| Left out, for steering    | Keeps it waiting too, and tells the user that the agent may have read it. It goes out again with a new `turnId`, because the agent may ignore one it knows.                           |
| Left out, for other input | Counts it as read.                                                                                                                                                                    |

After `complete`, steering with `read: false` goes out right away as the next turn, with the same `turnId`, ahead of what the user queued and also while the queue is paused. If you leave `read` out, the message counts as read.

Your session gets returned messages one at a time, each as a turn of its own with the delivery `follow-up`. After `aborted` or `failed`, an unread message from another session fails instead, and its sender is told.

A send can be canceled: Cake gives up after 30 seconds, or later while the session reports `startingSince`, and then aborts the `signal` that it passed to `submit`. The user was told that the message was not sent, so never send it afterwards. The shared queue handles this for a start; honor `signal` in your own `submit` too.

**Agent-owned queues.** Return a session with `queue.list` and `queue.remove` only when your backend agent owns its own server-side queue. Keep the original `turnId` in every row. Return unconsumed inputs only, separate from transcript messages. Cake projects these rows and discovers optional controls from the live methods. Implement `queue.edit` to replace text, `queue.steer` to promote an existing row, and `queue.move` to move it before another ID in the same delivery lane (omit the destination to append). Direct steering uses `capabilities.steer` and `submit({ delivery: "steer", ... })`. If the agent stops before it reads a steering message, keep it in `queue.list` with the delivery `steer` and send it ahead of the user's next message. Cake ignores `read` here and can't put the message back for you. Return `queuePaused` on snapshots when pause is supported. Don't hold an input with `metadata.skipPausedQueue` in a paused queue, and end the pause with the last input that it holds. Emit snapshots for autonomous changes and one settlement for each accepted input, including aborted withdrawals. See the [public-only example](../../tests/fixtures/queued-integration.ts); no command extensions or presentation payloads are required.

**Input framing (`request.host.input`).** Cake passes `host.input` (`frame`, `wrapContext`, `unwrap`, `isCrossSession`) on `OpenSessionRequest.host` so both built-in and custom integrations can separate Cake reminders and non-image attachments into `<cake_context>` blocks before the user's words and strip them when reading transcripts back.

Project Sessions reconnect after a backend restart without `history`. If the integration declares `capabilities.recover` and implements `recover`, Cake saves each input in its restart journal (`state/recovery-intents`) before `submit` and removes it on settlement, withdrawal or rejection. On restart it reopens the session and calls `recover(inputs, paused)` with only the unsettled inputs; `paused` is true after a Stop. With a host-managed queue and no `recover` method of its own, `recover` in `host-queue.ts` does this. A turn that the agent still reports in `activeTurnIds` (or with `streaming`, if it doesn't name its turns) keeps the queue waiting until the agent settles it; one that it no longer works on is settled from its reply, or fails. Steering that went out again has an ID derived from its turn ID, so a restarted Cake recognizes it and doesn't send it a third time. Without `capabilities.recover`, Cake keeps only accepted turn IDs (`pendingTurns` on the binding) and reopens the session so receipts and the snapshot can settle them. It never resubmits. Either way, inputs already answered or canceled are not replayed. See the skill's [recovery guide](../../src/services/agent/skills/create-integration/recovery.md).

In Cake desktop, search Settings for `integration`, choose **Installed integrations** and enter the absolute path on the backend, or ask an agent to invoke `settings.integrations.install` with `{ "path": "/absolute/path/to/example.ts" }`. Verify the path and SHA-256 fingerprint in the confirmation. No tool parameter can grant approval. Cake saves the approved source under Cake home in `state/integrations` and registers it immediately. Changes to the original file do not change what runs. On restart, only snapshots matching the separate records in `state/integration-approvals` load. Those approval records are trusted Cake state: this check does not defend against someone who can also rewrite the approvals or Cake itself.

To bring an existing external session into Cake, right-click a project and choose **Attach Session…** (shown once an integration besides Pi is installed or turned on). Pick the integration and enter its external session ID. An agent can call `sessions.attach` with `{ "workspacePath": "/project", "integration": "example", "nativeRef": "thread_123" }`. Cake calls `history.inspect(binding, workingDirectory)` to check the ID; it never opens a live client or calls `submit` to do this. If `inspect` returns `undefined` or the integration has no `history.inspect`, the attach fails and nothing is saved. On success, Cake binds a new session ID to that `nativeRef` in the project root, takes its title, message count, timestamps and model from the snapshot, and opens it. Attaching the same ID again in the same project opens the existing Cake session (including a resolved one) and never creates a second one. Attach does not call `history.discover`, and the session list never shows an external session until it is attached.

**Integrations** appears in the Settings sidebar once there is anything to manage besides Pi: a built-in integration, on or off, or an installed one. Use `settings.integrations.list` to check the loaded descriptors and errors.

To update in place, choose **Update** on the installed integration or invoke `settings.integrations.update` with `{ "id": "example" }`. Cake re-reads the source path recorded at install; pass `"path"` to use another file. The confirmation shows the absolute path, the new SHA-256 and, if sessions are open, how many will reconnect. The new module must export the same ID. Cake loads and initializes it before changing anything, so a declined prompt, a different ID or a failing `initialize` leaves the running integration untouched. It then saves the new snapshot and approval and swaps the registry entry. Only after the swap does it close the old instance's live sessions and call its `dispose`. Bound sessions never show as unavailable; open views reconnect to the new instance.

Removal with Settings or `settings.integrations.remove` with `{ "id": "example" }` requires a separate confirmation and retains session metadata and the data directory. Sessions stay unavailable until the same ID is installed again. No rebuild or application restart is necessary.
