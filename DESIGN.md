# Cake

## Overview

Cake is a conversation-first macOS desktop workspace for working with coding
agents. Its visual identity draws directly from native macOS desktop conventions:
a quiet, cool-toned environment with compact utility chrome, tactile push
controls, translucent floating surfaces, and hairline split-pane dividers that
step back so conversations and source code remain primary. It should feel like a
focused native utility—closer to Xcode, Finder, or Notes than a web dashboard of
equally prominent cards.

This is a prose-first guide to visual intent, following the
[DESIGN.md format](https://github.com/google-labs-code/design.md). It intentionally
has no YAML token inventory or generated theme. Exact implemented values remain
in [styles.css](src/renderer/styles.css), and component variants remain in their
source. Implementation requirements belong in the
[renderer implementation guide](docs/development/renderer-implementation.md);
this document complements rather than replaces them. Update this guide when
approved visual direction changes, not for every local UI adjustment.

## Colors

The palette uses cool, low-chroma macOS system neutrals paired with a crisp
system-blue accent. Light mode pairs a bright near-white content canvas with a
softly tinted source-list sidebar and crisp white elevated controls; dark mode
layers graphite and slate surfaces (`background`, `sidebar`, `card`, `popover`)
with hairline borders rather than flat pure black. Preserve the same hierarchy
and semantic roles in both modes, using Cake's theme rather than a
feature-specific palette.

Use the semantic roles in [styles.css](src/renderer/styles.css):

- `background` / `foreground`: the main window canvas and ordinary readable content.
- `card` / `card-foreground` and `popover` / `popover-foreground`: elevated
  control surfaces, sheets, and translucent floating overlays with their paired
  text colors.
- `primary` / `primary-foreground`: high-emphasis push actions and active pills.
  Cake's primary is a high-contrast neutral, distinct from the system-blue accent.
- `secondary`, `muted`, and `muted-foreground`: recessed tracks, quiet fills, and
  supporting metadata. Secondary labels should recede without losing legibility.
- `accent` and `ring`: macOS system-blue emphasis, active toggles, and soft
  keyboard focus rings—never a decorative wash across every panel.
- `sidebar`, `sidebar-hover`, and `sidebar-active`: source-list navigation
  states. Selection remains clearly identifiable when the pointer leaves.
- `composer` and `user-message` / `user-message-foreground`: distinguish the
  input well and user-authored prompts from assistant prose.
- `success`, `attention`, `warning`, and `destructive`: semantic status and
  feedback, accompanied by a label or icon rather than color alone.

Use the shared component's existing treatment before assembling a new color
combination. Preserve contrast across normal, hover, active, selected, disabled,
and focus states in both themes.

## Typography

Use the native macOS font stacks: `font-sans` (`SF Pro Text` / `-apple-system`)
for interface controls and prose, `font-display` (`SF Pro Display`) for surface
titles, and `font-mono` (`SF Mono`) only for literal machine text such as code,
paths, commands, and identifiers. Counts, times, and labels use `font-sans`.
Subtle negative letter-spacing on compact controls and `tabular-nums` on
counters, timestamps, and metrics maintain native desktop poise.

Follow macOS desktop density while preserving root-relative scaling: navigation
rows, toolbar actions, inputs, and metadata use relative tokens (`text-xs`,
`text-sm`, `text-base`) rather than arbitrary pixel overrides, while conversation
prose has comfortable line height and measure for sustained reading. Establish
hierarchy through restrained size and medium/semibold weight shifts rather than
oversized web headings or all-caps labels. Long messages, code, and paths must
remain readable and inspectable; truncate navigation labels only where the full
value remains accessible.

## Layout

Project Chat is each project's home. Keep one focused conversation primary, with
generous room for explanations and diffs and a stable, clearly framed composer.
Above the message box is at most one thing to act on next, a to-do or an automation, with its label, text and controls on one
center line. What goes on without the user opens from one button in the message box, as one list.
The left project rail exposes project artwork and global utilities below the native titlebar. It ranks three levels: content rows (Cake Chat and projects) in full-strength regular text, with medium weight only when selected; quieter grey actions (New session, Search sessions) at the top; and compact grey utilities at the bottom, where Browser sharing is a status dot. Plan usage is there too, not beside the context gauge, because a limit belongs to an account and not to one chat. A small grey Projects heading with a folder-plus glyph separates the list; the whole heading invokes Add project in either rail width; project artwork retains its historical thumbnail size. Appearance → Left toolbar offers Full (persistent names), Slim (icons only), or the default Dynamic (compact, expanding on hover or keyboard focus). Auto-hide releases the layout track and reveals Full or Slim when the pointer reaches the left edge or keyboard focus enters the toolbar. No reveal button occupies the hidden state. The native editor also accepts a left-edge tap. Dynamic requires Auto-hide off. Enabling Auto-hide remembers the prior layout, using Full for Dynamic; disabling it restores that prior layout, even if the auto-hidden form was changed. Reveals overlay the conversation without shifting it; focus, active interactions and owned popovers retain the rail until safe dismissal. These preferences are shared application data, not hover state or OS fullscreen. Start the Projects heading and rows below a divider under the top actions. If the group is taller than the space above the bottom utilities, let it scroll independently of the actions and utilities. A small activity dot remains visible on project artwork in either rail width while any agent work runs in the project or for one of its conversations: its Project Chat, sessions, side chats, reviews, automations, and subagents at any depth, including one that outlives the turn that started it. Queued messages and questions that wait for the user are not work. A recent session shows its own state first, then the running dot for its subagents and side chats. The backend owns this one definition (`src/domain/projects/projectActivity.ts`); surfaces read it and do not derive their own. Settings and Usage are dedicated full-window application views with the same Back navigation, not side panes or OS fullscreen. On macOS, the close button does the same as Back while one of them is open.
The right Workspace accessory shows To-dos, Automations, Project Sessions, My Sessions, or Widgets, never alongside one another. The My Sessions tab
appears only while a registered project has one. When the last one goes, an open My
Sessions list gives way to Project Sessions, which stays open if one returns.
Project Sessions shows the focused project with fixed My Sessions and Delegated
section labels, each hidden while its own count is zero but never by a search. Without
a focused project, All Sessions retains the grouped list of registered projects.
My Sessions lists unresolved families containing a User Session across registered
projects, with each row's project icon beside its title. My Sessions counts, on the tab
and the section label, count each family once and leave out its child sessions. Everywhere a session is listed, and
in the bar above the composer, a small icon marks one that runs on an integration;
the model button leads with the same icon and names the integration in its tooltip;
Pi sessions stay unmarked. In a session row it leads the metadata line, smaller than and
never beside the project icon. The left rail names it only in the tooltip. Parents start collapsed;
search reveals matching descendants and their ancestors. Unread settled roots come
first, then read settled and idle roots, then running roots. Sort settled roots
newest completion first within each group;
legacy sessions fall back to their last activity time. Under the title, keep the compact status,
known line counts (including +0 −0) and worktree together. Shorten long text before it crowds out
the counts or worktree. The counts are one total of committed and uncommitted lines; a small gray
dot after them means that some are uncommitted, and the tooltip gives both parts. A delegated session that needs
something says so in place of its last activity time: "Waiting on you" with the amber dot, then
its place in the merge queue. Only the session's own question or interruption makes it wait on you. A to-do that
needs attention says so on the to-do, not on the sessions linked to it. That text always names the queue: "In merge queue" with the minutes
left or what its batch does, "Queue stopped" after a problem with the reason in the tooltip, "Queue paused" while the target
branch waits for a repair, or "Held in queue". Work held in the queue for a reason, and finished work whose merge Project Chat
holds, says "On hold" with the reason on a third line, in muted gray and cut at the end of the line,
with all of it in the tooltip. The to-do of work that Project Chat holds says "On hold:" with the reason,
and is not "Ready to merge".
A small gray lightning icon after the title marks a session on the fast track, which skips the queue.
The merge queue view and its history use the same icon.
A queued session shows the merge icon where the status dot goes, not a dot in another color. It is
muted gray and still while the session waits, is held or its queue stopped or paused. While its batch runs,
the icon has the accent color and a thin ring with a brighter arc that turns slowly around it; with
reduced motion the ring stands still. The ring, not the color, tells it from waiting work and from
the blue dot of a working session. The status icon of a to-do shows its queued work the same way. Amber and blue dots replace the icon; the
icon replaces a green one, because a queued session needs nothing from the user. A session that
waits for background work says "Running 53 min" or "Queued 26 min" and shows the command description
on a third line when available, with all of it in the tooltip. Its dot is blue, or gray while everything is queued. Without any such text,
the time stays; it is the only sign of how long the session has been idle. A row in My Sessions says "Waiting on you"
only after the session asked a question, and its place in the merge queue after the user added it. A collapsed Delegated group shows the amber dot too, but nothing for the merge queue.
The permanent global Cake Chat
is not a session row. Resolved disclosure, count, and paging belong to each project's archive.
Only the selected project shows Auto-merge beside the Delegated label, if eligible; the
switch keeps that place while Delegated is empty. Its
conversations also show the switch in the opened list of background activity while work is
running. A project with a merge queue also shows a Merge queue row above
Delegated, with the sessions that work for the queue under it, each with its task in
place of the activity time. Those sessions appear only there and do not count as Delegated.
Beside its name the row counts down to the next batch ("3 in 12 min · 1 held"), in seconds during the
last minute, or says what the running batch does. When no batch starts by itself, a second muted line
says why, cut at the end with all of it in the tooltip: "On hold:" with the reason, "Waits for you to
start", "Merge manager decides", or what stopped or paused the queue. In the view the heading is the problem itself, such as
"Check failed", with "Stopped" or "Paused" under it.
The row opens the queue in the main pane in place of Project Chat, without a composer. The Queue view answers in this order: the state with its actions
beside it, who acts next, what failed, why, and which work it is about. Each fact is there once. A
problem has one colored dot, beside its heading, and no tinted panel. Each step of a check is one row with its
time, failed tests, status and link, and opens its own log, error and commit in place. During a repair, one line says what goes on and since when: the agent works, Cake runs a command for it, or nothing runs, which turns the heading's dot amber. An outlined button beside it opens the session. If only the user can go on, Start again is the
primary button; otherwise the text names who sees to it. Longer explanations, earlier checks and repairs open on demand.
Actions for selected work appear with the selection. A divider
separates the next batch, even when it is empty. History shows past batches and fast-track merges separately. Settings
opens the same batch-start controls as Project settings. In Code and Browser, the same Workspace strip also offers Chat,
which shows the focused conversation without duplicating it in Main. Widgets is always available. It opens a directory of pinned tabs and recent widgets
linked to this project, or the chosen full-pane widget. Back returns to the directory;
the title switches widgets. The strip chevron changes or clears a pinned choice.
Pinned choices survive relaunch; applicable tabs keep their views across tab switches
and release them when leaving scope. Unpinned views run only while open. As the pane
narrows the strip collapses by measured fit, never overlapping: Sessions shortens its
label, My Sessions and Chat use icons, then Widgets, then all tabs use icons with compact count badges. Only
then does the widget tab fold into its chevron menu. Labels stay in tooltips and
accessible names. The accessory
can close without hiding global actions. Persistent clickable
breadcrumbs show the conversation's full ownership path and a direct route home.

The shared [app shell](src/renderer/components/app-shell-layout.tsx) owns the macOS
arrangement: traffic-light-safe titlebar drag regions, project rail, central work
surface, and resizable Workspace accessory. Center the mode switcher on the window,
moving it over only when a side needs the room. The title bar holds only what is for the
whole window: no title and no button of one chat. At its right end is the Workspace
button, and left of that Update while Cake has a newer version. Update keeps its word and
width in every state; the icon, color and tooltip change. Each
desktop chat has one compact header row at the top of its pane. It starts in line with the
reading column, with the project icon and name, which open Project Chat, then the session
title and any other steps of its ownership path. A session has Back before the path. The row
ends at the pane's right edge with the chat's own buttons, in this order: Review changes, Artifacts, Terminal and Side
chats. Permanent chats have no Artifacts button, because they collect too many; the
library in the left rail has them all. In a narrow chat the title shortens first, then the
buttons drop their counts. No button
disappears, except Terminal on a phone held sideways. A setting for all chats goes in Settings, not in
this row. In Project Chat the pinned topic or to-do
heading joins that row after the project, keeping its checkbox and actions. It moves
there in one short step before it would reach the project name, so it rests either below
the row or in line with the name; without a heading the project stands alone, and while
the chat shows one to-do its bar names the project instead. The row stays while
the transcript scrolls or loads. Headings and titles keep to one line and truncate, shortening the project name before a session
title, with the full text in the tooltip. This is the only place the title appears:
tool companions and the composer do not repeat it. While Code or
Browser hides the chat, the tool pane's header shows the path and the chat's buttons; when
a side chat or artifact replaces a narrow chat, they stay above it. Center the Workspace strip within
the right pane. The shared
[workspace chat layout](src/renderer/components/workspace-chat-layout.tsx) can keep
the same focused conversation beside its tool surface; it is not an arbitrary
multi-conversation split. Reuse these layouts rather than imposing a second shell.
The global drop-down Cake Chat and Quake terminal retain their separate behavior.

Only permanent Project Chat has a right-gutter Scroll Navigator. Each stop jumps to one
contiguous Topic or To-do; returning to a task adds another stop. Marks are thin hairlines: gray
once seen, and green (`success`, as the unread session dot) while the section's newest message has
arrived but not been on screen. The newest mark of a to-do with a running session has the running
dot's `accent` color and pulse, which wins over green; reduced motion keeps only the color. Needs
attention has no color here. The current mark is longer and brighter. Each mark also describes its
state in words. Seen messages are remembered per device with the window state. Hover and keyboard
focus reveal a mark's title to the left of the scrubber. The reading position keeps the
current heading pinned across replies and background reports. A Topic is open or
closed. Its heading closes and reopens it with the same quiet hover action as a
to-do's, and a closed one says "Closed" beside its title. Make to-do explicitly links
its original turns and replies to new work. A known task outside the loaded list keeps a read-only heading. The Scroll Navigator
fits as many stops as its height allows. The highlight moves within the visible page in either
direction; the page changes only when the reading position leaves its range. The final page fills
any empty slots with preceding stops and stays visible while reading within that overlap. The two
end cues show chevrons where conversation continues, independent of the visible stops. The cue
just below the last visible stop stays a dot when the latest content fits above the composer, even
with whitespace left to scroll. The transcript pagers own loading messages. Reading on is
enough to load more in either direction: show no button or label for it, only a small spinner while
a page loads, and an error with Retry if it fails. Opening a to-do row
shows that conversation and assigns new messages to it until the user switches or chooses All
messages. The sticky to-do title also opens that conversation; choosing the selected row again
returns to All messages. The row chevron controls details independently. Focus shows the
complete conversation ranges assigned to that to-do, with the same visible work logs and
live replies as All messages. For a project-owned to-do, Focus stays in the chat that opened it. Cake Chat and
its owning Project Chat show the same paged ranges in chronological order, with a
source link on each range. All messages returns to that chat's own transcript.
Focus on a topic, from the Topics list, does the same. Focus is a view of the chat, not a chat of
its own: the composer, its draft and its model are the chat's, and a message sent there is in both
views. **Continue in a new session** is the way to work on a subject separately.
Explicit original links may contribute exact history, never nearby turns or a whole
chat. Shared agent recall reads the same authorized dialogue as quoted evidence;
it does not import a transcript or grant access to other chats.
An agent can offer one to four answers to a decision. They are small outline `Button`s in one row
under the whole message, wherever the agent wrote them. A click sends the label as an annotation on
the question. The chosen button keeps a check, the others can no longer be clicked, and the sent
message shows the question above the answer. The row does not expire with newer messages.
A genuine subject change starts a topic whether or not it has a linked to-do.
Follow-ups stay under the same heading. A heading is a short summary, never the
message's own words: until there is one, show "New message", "Untitled topic" or, for
old untitled history, its date. Topic detection uses the normal reply;
it does not create a to-do. Project and global Cake Chat and their Side Chats
save topics in chat memory.
Ordinary Pi Sessions (including managed Project Sessions) and their Side Chats
save titles as presentation entries in the Pi branch. The Global Sessions
picker opens these same Project Sessions. Project Chat also titles sliced-in
history and bounds long stretches at twelve human turns. Other chats show no
heading until there is a title, and keep existing task sections. An open to-do conversation keeps its single-task view without the
Scroll Navigator; external terminals and non-Chat readers do not show it.

Separate panes with single-pixel hairline borders (`border-border/65` to
`border-border/75`) and interactive [ResizeHandle](src/renderer/components/ui/resize-handle.tsx)
splitters rather than heavy margins or nested card boxes. Keep dense lists
compact and reading surfaces comfortable. Preserve flexible widths, independent
scroll regions, and composer access as panes resize or the window narrows.

### Phones

The browser app has a phone layout. Size alone selects it (`phone:` in
[styles.css](src/renderer/styles.css), `isPhoneLayout()` in
[phone-layout.ts](src/renderer/lib/phone-layout.ts)), so it also applies without
touch. A narrow window of the desktop app never gets it. Use `phone:` for phone
sizes and `touch:` or `useTouchLayout()` for what tablets need too; don't add other
breakpoints for phones.

- One surface at a time, at full width. Chats and the composer keep 8–12px side
  margins. Projects and global utilities open in a drawer from the menu button. Upright, every
  other surface is [a tab](#touch-screens-held-upright); sideways, the Workspace panel covers
  the conversation.
- Text steps up by overriding the type tokens: prose and labels are 16px, secondary
  text 15px. Fields are at least 16px, because iOS zooms into smaller ones. Never
  disable pinch zoom.
- Controls have a target of 44px, or 40px inside a group. Set this in the shared
  component. Actions that desktop reveals on hover stay visible.
- A context menu needs a visible button, because iOS sends no `contextmenu` event for a
  long press. Use [PhoneActionsButton](src/renderer/components/ui/phone-actions-button.tsx).
- iOS draws its own menu and handles at selected text, and a page can't turn them off or
  read their position. Actions for text selected by touch keep clear of both
  ([touch-selection-position.ts](src/renderer/lib/touch-selection-position.ts)). This and
  [BottomDock](src/renderer/components/ui/bottom-dock.tsx), which holds a short form above
  the keyboard, follow the latest press, not the screen size: a tablet can have a mouse.
- Until messages arrive, the chat pane says only what it waits for, centered and without the
  composer. [ChatLoading](src/renderer/components/chat-loading.tsx) does this on desktop too,
  after 300 ms so a fast connection shows nothing, and offers "Try again" after 10 s. A chat
  that already shows messages keeps them and its composer. Before the app starts,
  [index.html](src/renderer/browser/index.html) paints the same layout; keep its colors and
  sizes equal to the tokens. A list that is still loading never says it is empty.
- The page never scrolls sideways. Wide tables scroll inside themselves.
- The composer and Send stay above the keyboard. When little height is left sideways, the
  conversation title and its buttons move into the title bar. Upright the tabs keep that bar,
  and the chat's own row comes back when the keyboard closes.
- Opened from the Home Screen, surfaces and scrolling content reach the screen's edges.
  Only controls and the last line of a list stay clear of the home indicator and cutout,
  with `pb-safe-*`, `safe-x` and the `--safe-*` variables in
  [styles.css](src/renderer/styles.css). These are zero in a browser tab and on desktop.

### Tablets and other touch screens

A tablet on its side keeps the desktop's panes, but nothing on it may need hover. `touch:` and
`useTouchLayout()` in [phone-layout.ts](src/renderer/lib/phone-layout.ts) decide this for
the browser app, phones included. They ask for a touch screen, never for a width or a
browser name: an iPad is as wide as a laptop and calls itself a Mac. An iPad with a
trackpad still counts, because it can be touched at any time.

- Projects and global utilities open in the phone's drawer. The menu button stays visible
  over it and closes it again. The saved Auto-hide and Layout of the left toolbar don't
  apply, aren't offered in Settings and are never changed.
- Actions that hover reveals on desktop stay visible, in a row below the content instead of
  a column beside it. A context menu has a visible button, except that of the message box,
  which the user did not want there.
- Cake never focuses the message box by itself, because that opens the keyboard. All
  automatic focus goes through `focusAutomatically` in
  [slash-command-combobox.tsx](src/renderer/components/slash-command-combobox.tsx); ask for
  it with `ComposerDraftStore.requestFocus()`, not with `input.focus()`.
- An Apple Pencil hovers, but Safari still matches no hover media query, so Tailwind's `hover:`
  never applies, and it never shows a native `title`. What hovering tells, such as a shortened
  title, goes in the shared Tooltip: `data-tooltip` on any element, or
  `{...describedTooltip(text)}` if neither the text nor the accessible name says it. It stays
  away while the element shows the same words in full.
- Tooltips and hints name a shortcut only once a key press proves that a keyboard is connected.
  Ask `showsShortcuts()` in [shortcut-hints.ts](src/renderer/lib/shortcut-hints.ts) wherever a
  key is shown. The shortcuts always work.

### Touch screens held upright

A tablet or phone held upright has no room for a panel beside the chat. Its top bar is one row of
tabs instead, and the chosen one fills the screen below it. `isTabLayout()` in
[phone-layout.ts](src/renderer/lib/phone-layout.ts) decides this from touch and orientation, and
`WorkspaceNavigatorStore.tabs` is what components read. The desktop app never gets it.

- [WorkspaceTabBar](src/renderer/components/workspace-tab-bar.tsx) holds the menu button, then Chat,
  To-dos, Automations, Sessions, My Sessions and Widgets with the counts and dots of the panel's
  strip. Code is the last tab on a tablet whose Cake can open VS Code. There is no mode switcher, no
  Workspace button and no second bar.
- Tabs show words while they fit, then only the chosen tab does and the others are icons with
  their counts, then all are icons. The names stay in accessible
  labels. If even the icons don't fit, the row scrolls and keeps the chosen tab in view.
  Each tab is at least 44px wide and high.
- The chat names itself in its own first row, as on desktop: Back, project, then the title, topic or
  to-do, with Review changes, Artifacts, Terminal and Side chats at the end. The name gets shorter,
  never the buttons; on a phone they show no counts there. Where a phone has no room for both, the
  title stays and the project goes, because Back leads there. Only the Chat tab has Terminal and Side
  chats.
- A blue dot on Chat means that this chat works. An amber dot on To-dos means that something waits
  for the user. Sessions count as they do in the panel.
- Choosing an item opens it in the Chat tab. The list's tab leads back to it, at the place where it
  was left. The browser's Back does too. A link that opens the panel on desktop selects its tab.
- The chat stays mounted behind the other tabs, and so does an open widget, so a draft, a recording,
  voice mode and the reading position last through tabs and turns. Hide the covered surface with
  `inert` and `visibility`, never by unmounting it.
- A tablet remembers the chosen list for each orientation, and whether the panel is open on its
  side. A window that gets lower while a text field has focus is the keyboard, not a turn.

### Automations

[AutomationsPanel](src/renderer/components/automations/automations-panel.tsx) is a tab of the
Workspace beside To-dos, for the automations of the project at hand. There is no page for them.

- A project's tab groups them by what they need: Needs review, Failed, Running, Waiting, Paused. Needs
  review has finished runs that were kept and automations that Cake suspended. Failed lasts until the
  failed run is resolved or a later run succeeds. Archived is closed at the end.
  [automation-groups.ts](src/renderer/lib/automation-groups.ts) decides this from the catalog.
- Cake Chat's tab groups them by project, with "No project" last.
- A row has the state, the next run or trigger, and how the last run ended. That result is part of the
  catalog, so the list reads no run history.
- The tab has a blue count while something runs, and one dot for the worst thing: red for a failure,
  amber for a review. Beside an icon the dot sits on the count's corner. A hollow dot means that
  everything is paused.
- A chosen automation opens in the tab. Pressing the tab again, or the line above the name, leads back
  to the list. Its runs and the form open in the main pane, and their breadcrumb leads back.
- Leaving the form keeps what is not saved. Only Cancel drops it.
- "Waiting in chats" ends the list: what waits for a time or an event in the project's chats, or in all
  chats in Cake Chat. It is not there while nothing waits.
- "Needs you" above the message box takes the kept runs and suspended automations of the chat's own
  project after its to-dos, with a bolt before the name. Cake Chat takes those without a project.
  Resolving the run, or resuming or pausing the automation, removes it. Never make a to-do for it.

## Elevation & Depth

Model depth after macOS desktop materials:

- **Everyday hierarchy:** rely on tonal surface shifts (`sidebar` vs.
  `background` vs. `card`), 1px hairline borders, and subtle micro-shadows
  (`shadow-2xs` / `shadow-xs`) on push buttons, text fields, and active
  segmented-control thumbs. Do not wrap every panel region in a heavy drop-shadow card.
- **Floating and modal surfaces:** reserve stronger ambient shadows, translucent
  fills (`bg-popover/95`, `bg-card/95`), backdrop blur (`backdrop-blur-md` to
  `backdrop-blur-xl`), and subtle outer/inner border rings for floating overlays.
  The shared [Dialog](src/renderer/components/ui/dialog.tsx),
  [Popover](src/renderer/components/ui/popover.tsx),
  [FloatingToolbar](src/renderer/components/ui/floating-toolbar.tsx), and
  [Tooltip](src/renderer/components/ui/tooltip.tsx) own those treatments.

Depth should clarify what sits on the window canvas, what is a tactile control,
and what floats above the workspace.

## Shapes

Use a tight, native macOS corner-radius scale rooted at `--radius: 0.5rem` (8px)
in [styles.css](src/renderer/styles.css): `rounded-sm` (6px), `rounded-md` (8px),
and `rounded-lg` (10px). Standard push buttons, inputs, selects, and navigation
rows use crisp `rounded-md` corners; sheets, popovers, and dialogs use
`rounded-lg` to `rounded-xl`; status badges and switches use `rounded-full`. Do
not introduce oversized web-style rounded cards or inconsistent per-feature
radii.

Icons come from the shared [icon catalog](src/renderer/components/ui/icons.tsx)
with crisp 1.5px–1.75px stroke geometry suited to 28px–32px desktop targets.
Project and session artwork uses the shared identity components rather than a
feature-local icon style.

## Components

The [component catalog](docs/development/component-catalog.md) is the entry point
for choosing controls; the files in
[components/ui](src/renderer/components/ui/) own their visual and interactive
variants. Compose existing primitives before adding a genuinely new pattern.

- **Actions:** Use `Button` for labeled push buttons (compact 28px `sm` and 32px
  `default` heights with tactile active press feedback and subtle `shadow-2xs`
  elevation on solid and outline variants) and `IconButton` (28px square toolbar
  target) for icon-only actions with an accessible name and tooltip. Destructive
  styling communicates a destructive operation, not general prominence. A native
  browser page paints over HTML: beside one, set `tooltipPlacement="above"` or, around `data-tooltip`,
  `data-tooltip-placement="above"`, use
  native menus, and expand content in place rather than in a popover.
- **Navigation:** Use `NavItem` and `SessionListItem` for macOS source-list rows
  with compact vertical rhythm, persistent selection fill (`sidebar-active`),
  subtle hover highlights (`sidebar-hover`), metadata, and trailing actions.
- **Inputs and choices:** Reuse `Input`, `Textarea`, `Select`, `Switch`, and
  `SegmentedControl`. Inputs and selects share compact 28px–32px desktop heights,
  crisp borders, and a soft 3px macOS focus halo (`focus-visible:ring-3
focus-visible:ring-ring/25`). `SegmentedControl` uses a recessed track with a
  raised `bg-card` active thumb; `Switch` uses an accent-filled active track with
  a crisp white thumb.
- **Settings:** Build pages from `SettingsSection`, `SettingsGroup`, and
  `SettingsRow`. A group owns the only border; rows inside it use hairline
  dividers, and an expanded editor uses a muted fill instead of a second border.
  The little guy at the bottom of the section list answers questions and changes
  settings; ⌘⇧J opens his conversation. He works at the real control: it shows the new value with
  Undo beside it, and a prompt shows its old and new text. His conversation stays at his own place,
  fits the section list, scrolls when it gets long, and never covers what he just changed. On
  phones he stands beside the section menu, and the page starts below the conversation. With
  reduced motion he changes places without jumping. Search only searches.
  Every setting has a fixed scope, so no control asks for one. In a browser, the section list has
  one group for the device ("This iPhone"), with Appearance, and "Cake" with the rest. A setting
  changed on the device shows "Use Cake’s setting", which makes it follow the Mac again.
- **Feedback:** Use `Callout` for a message the user must notice and
  `LoadingState` for pending work. Where the layout is known, draw the real page
  before its data: titles, labels, axes and empty tracks, with `PendingValue` for each unknown value
  and `Meter` for a bar that fills up. Never show a made-up number or a 0 meanwhile. One component
  has both states, so nothing moves when the data arrives. `Skeleton` holds other places after a
  300 ms delay. Numbers that are already there stay while newer ones load. Callouts use a tinted fill and an icon, with no
  accent bar. Keep `Badge` for an exception such as an error or an override; show
  ordinary facts as muted text in a `MetaList`. Use `StatusDot` for live state; it
  pulses only while work is running.
- **Conversation:** Every chat surface uses the shared
  [Chat](src/renderer/components/chat.tsx). Preserve the distinction between
  user messages, assistant reading surfaces, tool activity, and inspectable
  context. In a session that several people use, other people's messages sit on the
  left under their name; the user's own stay on the right without one. Reuse [AI Elements](src/renderer/components/ai-elements/) for Markdown,
  code, and source presentation rather than styling raw text as a new viewer.
- **Supporting surfaces:** Reuse shared panels, disclosures, attachments, and
  translucent overlays (`Dialog`, `Popover`, `Tooltip`, `SidePanel`). Show rich
  content when it helps the task, not to replace a clear conversational answer
  with extra chrome.

## Interface text

Leave out text the user can act without. Use one term for each concept and say what
a button does. A setting keeps a visible description only when its label is not
enough; put a secondary explanation in `HelpTip`, which opens by hover, keyboard
focus, or click. Warnings about cost, privacy, or data loss stay visible.

State each fact once on a page. Separate facts with space in a layout and with
commas in a tooltip, native option, or accessible name, never with a dot or slash
between them.

Long lists, like chat history, load more as the user scrolls, by pointer or keyboard, instead of
with a button. Show a small spinner while a page loads and an error with Retry if it fails. Use
[HistoryEdge](src/renderer/components/history-edge.tsx).

## Do's and Don'ts

- Do keep the user's current conversation or task visually dominant.
- Do maintain compact macOS desktop control heights, hairline borders, and
  consistent concentric corner radii.
- Do reuse semantic tokens and shared variants before introducing new styling.
- Do keep hover, active press, selection, keyboard focus halo, and status
  distinguishable in both light and dark modes.
- Do preserve readable contrast, accessible labels, and full keyboard access.
- Do use restrained, spring-tuned motion to explain transitions and respect
  reduced motion.
- Do review each changed screen in one screenshot from the
  [visual harness](docs/development/visual-capture.md), with more themes or window
  sizes only if the assignment asks for them, and use the
  [verification guide](docs/development/agent-verification.md) for behavior.
- Don't use oversized web-marketing typography, bloated control heights, or
  heavy card-in-card drop shadows for ordinary workspace layout.
- Don't use colored left borders, sparkle icons, or decorative share bars.
- Don't hard-code a feature palette, add decorative fonts, or duplicate token
  values here as a second theme source.
- Don't build feature-local substitutes for shared controls or conversation UI.
- Don't hide essential meaning behind color, hover-only disclosure, or animation.
- Don't treat this guide as an automatic renderer, accessibility proof, or reason
  to redesign otherwise consistent existing UI.
