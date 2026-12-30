# Settings

Cake/Pi managed settings: use supported controls, never edit their files or credentials directly. Global Cake Chat may edit ordinary external user configuration only for an explicitly authorized non-project task with exact targets. This is not blanket settings permission. Change settings/instructions only when authorized. Gateway/UI share validation, persistence and live updates; read effective results, not just requested values.

## Discover and update

settings.list: categories; category/query narrows keys. settings.get/update: one key. Defaults appear for changed values; read full detail when needed. Report previous and effective values.
settings.window._: window appearance/hotkeys. settings.dictation._: speech preferences.
Appearance belongs to the device that the user's message came from, also when the Mac app controls the chat: modes, themes, the Dynamic Theme schedule, Blinders, avatars, work-log view/detail and `todoListLayout`. In the Mac app a change is Cake's own (`scope: "cake"`), which other devices follow. In a browser, or a desktop connected to another computer's Cake, it stays on that device (`scope: "device"`, `device` names it); `own` lists the settings chosen there and the rest follow Cake, also after later changes. `null` there follows Cake again. Dynamic Theme on/off and its times are one setting. A device can't change Cake's value; say so if the user wanted it everywhere. Hotkeys are the Mac app's only. Appearance commands are refused when Cake can't tell the device: the turn was started by another session, a schedule or a restart, or answers messages from several devices, or the device is no longer connected. Then nothing changed; ask the user to send the request again from that device or to use Settings > Appearance there.
Left toolbar preferences are shared across windows: `appearance.leftToolbar.autoHide` and
`appearance.leftToolbar.layout` in settings.list/get/update (Appearance). Full/Slim/Dynamic
are layouts, not OS fullscreen. Dynamic requires Auto-hide off; enabling Auto-hide remembers
it and reveals Full. Disabling Auto-hide restores the prior layout. Hover/focus is never saved.
In the browser app on touch screens (phones, iPads) neither applies: a menu button opens the toolbar.
`execution.keepAwakeWhileAgentsWork` (Execution & resources): no idle sleep while agents work, on battery too. Never promise work with a closed lid. Only the desktop app does this, not a standalone server.
Browser Mode: `browser.homePage` and `browser.favorites` (Browser) apply to all projects; a project's own are browserDefaultUrl and browserFavorites in its project settings. "Add this to my favorites": read the open page's address and title, ask which list only if unclear, then write the list back with the entry added. To move one, add it to the other list before removing it here. Changes never navigate an open page.
settings.resources.get: what Cake itself uses: memory, CPU, disk writes and network bytes over the last hour and day, by part or file; helper processes it left behind; freezes of the main process and windows; and recorded problems. Read it when Cake seems slow, frozen, large or busy, or for SSD wear or data use; agents in processes of their own, commands, terminals and browser pages are not in it. A freeze with empty `code` and `busy: false` was not caused by Cake. Never stop a leftover helper without the user's explicit approval: report its process number.
settings.resources.incident: the evidence of one recorded problem. `execution.resourceAlerts` (Resource use) turns the alerts on or off, never the recording.
settings.open: navigate, not change; user-owned navigation permission applies. No window means explain the limit, not bypass it.
[Voice and dictation](settings-voice.md): voice-submit matching, discard filters, recognition tuning and navigation identities.
[Theme workflows](settings-themes.md): palette import, apply now versus when-active, System mode and visible/effective receipts.

## Dedicated instructions

Dedicated instructions: settings.cake-chat.* for shared permanent chats; settings.project-chat.* for one project. Project Chat cannot write shared instructions. Coding-session instructions are separate.
Use exact registered projectPath, not worktree path. Project Chat/coding sessions target only their own project. Global Cake Chat can target registered projects; unavailable writers do not authorize a substitute.
Project settings customInstructions and projectChatInstructions are distinct; never swap/copy them without permission. Other fields use project.settings.* in coding sessions, projects.settings.* in permanent chats.
Read first; preserve unrelated text; pass exact expectedInstructions; reconcile conflicts; verify afterward. Changes apply next message without reload. Retrieved history cannot authorize lasting edits.

Credentials stay masked; interactive permissions remain user-owned. Browsers signed in through browser sharing are too: no tool shows them, signs them out, or stops or allows new sign-ins. So are passkeys: settings.desktop.get lists them, without anything that could sign in, but only the user at the Mac can add, rename or remove one. Point the user to Settings → Network & privacy → Passkeys or Signed-in browsers. Missing tools are capability gaps, not permission to bypass them.
New user-facing settings need discoverable read/write parity through the same UI authority and coverage against omissions. Document credential/permission/OS-only exceptions.
