# Visual capture harness

Cake owns a small Playwright harness for repeatable screenshots of Cake UI. It seeds isolated data, launches the compiled Electron application or a real Chromium browser against the compiled Cake server/browser host, waits for scenario-specific work, applies a named interaction, and writes a PNG. Browser captures are actual Cake browser pages backed by an isolated local Cake backend—not a Vite preview or decorative mock. No development-only behavior is added to the product.

## Usage

```sh
pnpm visual:capture --help
pnpm visual:capture --list
pnpm visual:capture assistant-markdown-code
pnpm visual:capture appearance-settings
pnpm visual:capture appearance-settings --state characters
pnpm visual:capture assistant-markdown-code --state hover --theme light
pnpm visual:capture inline-links --state hover --theme dark
pnpm visual:capture browser-shared-chat --width 1440 --height 900
pnpm visual:capture browser-shared-chat --width 1440 --height 900
pnpm visual:capture browser-vscode --width 1440 --height 900
pnpm visual:capture vscode-terminal --state top --capture window --width 1440 --height 1000
pnpm visual:capture vscode-terminal --state bottom --capture window --width 1440 --height 1000
```

The command starts at once and builds Cake before launching it. Only its build can wait, for [two other screenshot builds](agent-verification.md#screenshots-and-the-queue). **Electron captures default to slim output**: no Swift compilation/toolchain probing or speech-asset downloads, and no native helpers left over from a previous full build. Browser scenarios build both `out/server` and `out/browser`. Only when a scenario genuinely needs bundled local native speech, opt into `CAKE_BUILD_MODE=full pnpm visual:capture <scenario>`. Use `--no-build` only when those assets are already current. Each run creates isolated temporary `CAKE_HOME` and explicitly sets `PI_CODING_AGENT_DIR` beneath it (plus Electron user-data for desktop scenarios) and removes them after success or failure. Browser scenarios use seeded Pi transcript and project files with a real server; `browser-vscode` requires the installed `/opt/homebrew/bin/code-server` and fails clearly rather than substituting a fake editor.

`screen-capture-overlay` captures the real hidden native overlay against a synthetic still (never the user's desktop). Its `default`, `destination`, `destination-project`, `annotate`, `annotation-input`, `annotation-details`, `color-picker`, and `capture-preview` states cover the compact movable strip, the first-screen destination menu with capture-scoped disclosures (all projects collapsed, or only the preselected Project Session's project open), numbered arrows/freehand over varied backgrounds, the shared annotation composer, the theme-independent annotation palette, and hold-Enter automatic bounds with move/resize handles. The `recording-external` state checks automatic recording on a simulated 4:3 iPad after Attach & next. The `recording`, `recording-paused`, `recording-review`, `recording-move`, `recording-draft`, `recording-sent-image` and `recording-sent-close-ups` states talk and draw on a picture of the fixture's own window: while recording, paused with the marks intact, the words with their marks after Stop, a mark being moved, the draft after two screenshots in a row, and the images that a session receives. `recording-badges`, `recording-badges-image` and `recording-badges-close-ups` show adjacent rail icons with ten marks in review, in the exported screenshot and on the first sheet of close-ups. Capture appends the image and its numbered multiline notes to the destination draft without sending. Copy writes image and plain text together through Electron; destination apps may choose to paste only one format. Cake's composer preserves both. Crops retain original marker numbers and omit drawings outside the cropped bounds. Use the default region capture; whole-window capture targets the owner Cake window.

`background-turn` shows Cake Chat while the agent works on a subagent's report and the user's message waits.

`opened-todos`, and `browser-opened-todos` for the browser app and phones, show the rows for to-dos opened from
the bar above the message box, needed or suggested, each with a short and a long title.

`settings-helper`, and `browser-settings-helper` for the browser app and phones, show the little guy in Settings with a
scripted model: at rest (`default`), his open field (`asking`), a conversation with a follow-up (`follow-up`), a new
dictation word (`word`), a changed prompt (`prompt`) and something that only the user may do (`refusal`).

`integration-icons` puts sessions on a declared icon, a built-in icon and no icon beside Pi sessions. `my-sessions` checks that a row's project and integration icons line up with their text; `sessions`, `local-session` and `worktree-session` cover the session list and composer bar; `settings`, `picker` and `chosen` cover the setting.

`sidebar-session-groups-long`, and `browser-sidebar-session-groups-long` for the browser app and phones, show
where a session group with more than 40 sessions ends, with "Show more" above the resolved sessions.

`source-update` shows the Update button of the title bar with made-up update states: `default` (with the
Workspace open), `workspace-closed`, `hover`, `updating`, `failed` and `library`. It checks that the button has the
same place in each and overlaps nothing. Up to 620 px wide it shows the phone's icon instead. It starts no update.

`add-to-merge-queue` shows one of My sessions with three commits: the button beside Merge (`default`), the session in
the queue after a click on it (`queued`), and what it says when the queue finds a conflict (`conflict`). Its queue and
its repository are real. Use `--capture window --width 1440` for the Mac and `--width 820 --height 1180` for an iPad.

`merge-queue-view` shows the merge queue in the main pane and its row in the sidebar: `waiting`, `selected` (only
the user starts batches), `starting` (right after the press, before Cake answers), `checking`, `add-all`, `add-selected` and `add-confirm` (work that waits while a check runs, and the confirmation that adds it), `parallel` (per-step output), `rechecking` (live check after repairs, nothing waiting), `history`, `queue-settings`, `repairing` (an agent has a batch whose check failed), `repair-waiting` (it waits for a command on main), `repair-session` (that session with the same wait), `repair-idle` (nothing would wake it), `repaired` (that batch in the history), `closing` (merged sessions that Cake still closes), `merge-now` (the confirmation for a batch in repair with a held session), `stopped` by that agent after a failed test, `asleep` (the check waits for the Mac to wake up), `empty`, `landing-hold` with a session that Project Chat holds, `all-held` where all of them are held for a reason, and `settings` for its part of Project settings. It renders the
real app over made-up backend updates, because no seeded backend holds a check or a repair still. At 620 px or less it is
the phone layout.

`sidebar-session-groups-queue` opens the queue of a real backend while it waits for a manual start (`default`) and `checking`;
`sidebar-session-groups-queue-empty` while nothing waits, and `browser-merge-queue` in the browser app and on phones.

`session-waits` shows what each delegated session waits for, another session's merge included, while a to-do linked to four of them needs attention: `default`, `narrow` at the smallest panel width,
and `collapsed`. A running batch takes all waiting work, so it renders the real list and Stores over made-up backend
updates instead of a seeded backend.

`background-jobs` shows what a session left running, in the whole app over made-up backend updates: `default` and
`output` with two jobs, `command` with a long script that has written nothing, `queued`, `sidebar`, `phone`,
`phone-output` and `phone-command`. The output states also check that the bar
brings the jobs back into view, that output with Markdown of its own opens unchanged at its newest line and that no
job ends up under the bar.

`activity-pill` shows the pill above the message box with the next to-do, queued messages, voice mode, a
draft and nothing at all: each of its states also has `-open`, `-touch` and `-touch-open`. It fails if the
distances around the message box are wrong, if the pill covers the end of the chat, or if a new count moves
anything. It renders the real app over made-up backend updates. `many-open` has more rows than fit, and
`many-changes-open` also checks that they stay in place while sessions start and finish.

`chat-item-errors` shows a Project Chat with two items that could not be shown, one with its details open. It
renders the real chat the same way, because Cake's own projections never produce such items.

`ephemeral-instructions` shows a Project Chat with three active skills: `closed` with the pill above the message
box, and `open` with the list, one skill's text and one skill kept until the next compaction. It also renders the real chat over made-up backend updates.

`stop-options` shows a working session's Stop button after a hold (`options`), with nothing waiting (`empty`), while it
stops after this step (`waiting`), and with a paused queue (`paused`, and `incoming` if only another session's message
waits). `phone-options`, `phone-waiting` and `phone-paused` are the same at phone size. It renders the real app over
made-up backend updates, so that the step never ends.

`voice-mode-controls` shows voice mode on a touch screen at the size that you ask for: unsent words with Send
and Clear in the `chat` and on the `board`, each also while muted (`-muted`), after a pause in the middle of a sentence
(`-unfinished`), and while the agent works (`-working`) or answers (`-answer`). The board states fail if anything in the top row
overlaps. Use `--width 744`, `820` and `1180` for iPads and `640` for a narrow window.

`automation-list`, `workboard-list`, `artifact-library`, `activity-history` and `mcp-project-servers` seed realistic
lists: long titles, every state, failures and a second page. Use them to compare list layouts.
`automation-list`, and `browser-automation-list` for phones and tablets, show the Automations tab: its sign from another
tab (`closed`), the list in a project (`default`) and in `cake-chat`, `empty`, `no-match`, one automation (`detail`,
`suspended`), the runs of all (`history`), one `run` and the form (`edit`).

`plan-usage`, and `browser-plan-usage` for the browser app and phones, show the limits of two offline
integrations and a fake Codex. `unavailable` refreshes them. One integration then fails, and Codex is signed out.
`tokens` shows estimated cost over time for made-up sessions, and `loading` the same page before its numbers.
`browser-plan-usage` also has `limits-loading`, `limits-partial` with one agent that has answered, and
`limits-filling` and `tokens-filling`, which stop the bars `CAKE_VISUAL_FILL_MS` (200) after they start. `project` selects one project, switches to token counts and inspects a day.

`browser-message-triggers` shows what waits for a time or an event in a chat (`default`, `opened`, a failing
`check`, one `given-up`, the `dialog`, and in `switch` the question before another model stops background
work) and in the Automations tab (`automations`, `automation`).

`widget-template-update` shows a widget whose template has a newer version: the Update button in the chat (`inline`) and
full screen (`fullscreen`), and the same chat card with the new program and Undo after a click (`updated`).

`widget-repair` shows a widget in a chat that stopped (`default`), and the same card after a click on Repair, with the
chat that got the request (`requested`).

`widget-recording` shows a widget in a chat with its own recording button (`default`), and full screen after one click
on it (`recording`).

`widget-voice-mode` shows a board full screen that has joined voice mode, while Cake listens (`default`) and `muted`.

`browser-voice-elsewhere` shows a Project Chat with a long project name while another device has voice mode
(`default`), with a long draft (`draft`), and after **End** (`ended`). A second connection to the real server holds
voice mode as an iPad, or as the Mac with `CAKE_VISUAL_VOICE_DEVICE=mac`. It fails if anything in the row overlaps.

`browser-drawing-widget` shows a widget that keeps its strokes only in the page: drawn on in the chat (`inline`) and
then full screen (`fullscreen`), which fails if its frame reloads, while its files download (`loading`), and when they
did not arrive (`failed`). Use `--ipad --engine webkit --width 1194 --height 834` for the browser without atomic moves.

`model-picker` covers the default for new sessions in `default-menu`, `temporary-default` and
`stacked-defaults`. Capture `default-menu` with `--capture window`, because the menu extends past the picker.
`model-picker-settings` compares the dialog for a Pi model, a Claude Code model and a custom integration's
model: `pi-selected`, `claude-selected` and `harbor-selected` show the current model, `*-configure` a newly
picked one, and `*-untouched` its settings before any change. `*-button` shows the composer bar with that model
chosen, also in the browser app and on phones as `browser-model-picker-settings`.

Named scenarios define their own fixture, readiness checks, allowed states, interactions, and capture region. Add scenarios under `scripts/visual-capture/`; do not add an arbitrary selector/action command language. The `inline-links` scenario covers artifact, workspace, website, session, and exact
message/attachment links in prose. Its `default`/`hover` states show link presentation;
`message` reveals and marks an exact visible message, `original` opens a previous-branch
Pi original, and `attachment` opens authorized vault text without adding it to agent context.
`todo-links` shows to-do links in a Project Chat reply, two of them to a to-do without messages, beside links that open nothing; its `open`, `done`
and `missing` states follow them.
`linked-media` shows the player that a link to a sound file opens (`default`), and with
`CAKE_VISUAL_VIDEO=/path/to/clip.mp4` a link to a video (`video`). Both fail if the file does not seek.
`pdf-artifact` shows a PDF file artifact beside the chat that links to it.
`file-navigation`, and `browser-file-navigation` for the browser app, iPads and phones, show the arrows of a file in full
screen: `default` at the last image, `first` at an image that the chat had not loaded, `missing` at a lost file, `pdf` and
`pdf-chat` at the second PDF, and after a `swipe` (touch screens only).
`answer-buttons` shows the answers an agent offers under its messages (`default`) and the sent reply after a
click (`answered`), or waiting in the queue while the agent works (`queued`); use `--height 1300` to see all three messages. `browser-phone-screens` has `answers` and `answers-sent`.
`context-topic-browser` exercises the Project Chat composer’s Context inspector with real, locally
scripted turns. It shows the open topics (`default`), linked originals (`opened`), and closed topics (`resolved`).
`message-stops` shows where the question that Up selects lands under a pinned heading: `newest` and `middle`.
`chat-header-image` shows a dark picture scrolled under the header row of a Project Chat with the right pane open (`project-chat`) or closed (`project-chat-alone`), or of a session (`session`).
`scroll-navigator-states` shows a seen, a working, an unseen and the current Scroll Navigator mark after a restart.
`topic-headings` replays a reply that left out its topic label: the named heading (`default`), its Scroll Navigator
stop (`navigator`), the placeholder while the reply is still running (`replying`), and a closed topic (`closed`).

`remote-workspace-session` opens sessions bound to installed fixture integrations. Its
`default`, `tooltip`, `long` and `long-tooltip` states show statuses in the cloud workspace
bar; `link` and `link-hover` show its marker as a link to the session's web page; `local` and
`worktree` show statuses without a cloud workspace. Use `--width 760` for the narrowest pane
and `--capture window` for a tooltip that extends past it.

`browser-phone-screens` shows every main screen of the browser app with realistic content; capture it at
390x844, and the chat also at 320x640, 430x932 and 844x390. `keyboard` shortens the viewport to the space above
an iPhone keyboard; it is not a real keyboard. `widgets` shows the Widgets list and `terminal` the open Terminal, which a phone held sideways doesn't have. Upright sizes of a touch screen have tabs instead of the Workspace panel. `workspace-turned` starts in the Chat tab, or with the Workspace closed on its side, and turns an iPad-sized page, where the Workspace is open; `workspace-turned-back` turns it back. Both fail if a frame shows the state of the other orientation. `message-links` shows titles and other words linked to Cake items in a paragraph, list, table and bold text, and `message-links-hover` a link's tooltip. Set `CAKE_VISUAL_PHONE_AUDIT=1` to print controls that are too
small to tap, cut off, or a page that scrolls sideways.

`passkey-settings` shows the desktop app's passkeys: one that works beside one from an earlier address
(`default`), none (`empty`), the code that adds a device (`add`), and the questions before a change. The pages
before sign-in need HTTPS and an authenticator, so `tests/integration/passkey-web-app.test.ts` captures them from
the real listener, at desktop and iPhone size in both themes, into `.visual-captures/passkeys/`. Google's button
is a stand-in there.

`browser-phone-dictation` shows dictation in the browser app at phone size: the button, recording, transcribing and
every problem. The page records and compresses a synthetic microphone; the Mac's answers are scripted.

Useful deterministic controls include:

- `--theme light|dark`
- `--width` and `--height` for the Electron renderer or Chromium browser viewport
- `--capture region|window` for Electron's scenario-owned region or full app content (browser scenarios always capture the full viewport). Full-window Electron captures composite the real captures of visible native WebContentsViews at their actual bounds and paint order, so embedded VS Code and Browser Mode are included.
- `--capture native` (macOS) records the hidden capture window with `screencapture`, at display scale, including the native traffic lights that page captures omit. macOS draws a window that was never shown, so nothing appears on screen; the lights have their inactive color. `title-bar-alignment` uses it to measure the shared title-bar center line; every state also asserts the mode switcher is centered on the window (±1px) and every title-bar control is a 28px square on that line. `chat-header-side-chats` shows the always-present Side chats list in the chat's header empty (`empty`) and with an open side chat (`items`).
- `--engine chromium|webkit` for browser scenarios. `CAKE_VISUAL_WEBKIT` names the `pw_run.sh` of an installed Playwright WebKit when this version's is missing.
- `--home-screen` for a browser scenario at iPhone size: Cake opened from the Home Screen, with simulated safe areas and a drawn status bar, camera cutout and home indicator. It shows Cake's layout, not iOS itself.
- `--ipad` for a browser scenario on a touch screen that can't hover, at any size, such as `browser-phone-screens --ipad --engine webkit --width 834 --height 1194`. It is not a real iPad.
- `--no-touch` for a phone-sized browser scenario without a touch device profile
- `--output <file.png>` or `--output-dir <directory>`

By default, PNGs are written beneath `.visual-captures/`, which is ignored by Git. Use a tracked location only when intentionally creating a reviewed fixture or baseline.

## Output contract

A successful run prints a short path summary followed by one stable line beginning with `VISUAL_CAPTURE_RESULT `. The remainder of that line is JSON containing schema version, scenario, state, captured PNG dimensions, absolute output path, MIME type, and SHA-256 checksum. This lets agents and automation consume the result without scraping the human summary.

A failed build, fixture setup, readiness check, interaction, or screenshot exits nonzero and identifies the scenario/state and intended file. Generated captures remain ordinary workspace PNG files: always display them inline in chat with Markdown image syntax such as `![Screenshot](.visual-captures/capture.png)`, never as plain clickable links. The harness does not depend on artifact presentation.
