# To-do grouping and pane behavior

[To-do details](todo-details.md) covers lifecycle, revisions, attention and links.

For an explicit attribution correction, use owning chat's messages.set-todo with exact original entryId and existing todoId/null. Only settled human-turn attribution in that chat changes; originals, task content and associations do not. Never rename/delete unrelated tasks or rewrite user text to fix a heading.
Pane/result-message Done controls mirror the same live item. Clicking a row opens its conversation. The chevron expands details. Every send in that conversation belongs to the same to-do regardless of subject until the user switches or chooses All messages. Completed and snoozed to-dos remain readable; sending requires an active target.
The paperclip stages a snapshot in the owning chat’s main composer. From All messages, an explicit reply to one to-do or its attributed response assigns that turn to it. Removing the attachment removes its target. A selected conversation takes precedence; replies to multiple distinct targets outside a selection keep all quotes without choosing one task.
User attention/done changes and confirmed resolve/restore reminders persist until a user message consumes them. Global chat hears session changes only for linked sessions. Historical reminders may be stale: list/read is current authority; fresh/reset context gets a bounded baseline.
