# To-do grouping and pane behavior

[To-do details](todo-details.md) covers lifecycle, revisions, attention and links.

For an explicit attribution correction, use owning chat's messages.set-todo with exact original entryId and existing todoId/null. Only settled human-turn attribution in that chat changes; originals, task content and associations do not. Never rename/delete unrelated tasks or rewrite user text to fix a heading.
Pane/result-message Done controls mirror the same live item. Clicking a row expands its details. The separate Focus action focuses transcript sections, independently of outgoing context; header/close/completion/snooze clears view focus. Focus never enters baseline/reminders and sending does not consume it.
The To-dos paperclip stages an immutable snapshot in the owning Project Chat’s main composer, or in Global Cake Chat if that is the current conversation. It preserves drafts and does not send or change To-do Focus. Normal attachment preview, removal, sending, queueing and failure recovery still apply; later focus or edits cannot rewrite the snapshot.
User attention/done changes and confirmed resolve/restore reminders persist until a user message consumes them. Global chat hears session changes only for linked sessions. Historical reminders may be stale: list/read is current authority; fresh/reset context gets a bounded baseline.
