# To-dos

## Track and close

Track durable ongoing building, multi-step research and discussions/decisions to revisit. One to-do per outcome: carry todoId through sessions.fork, subagents.start and sessions.create for investigation, implementation and review; never create phase items. Reuse existing/session-created items. No new to-dos for routine one-shot actions (merge approved work, open websites, navigate, direct answers/lookups), even with multiple tools, delegation, verification or blockers. Update underlying tasks for blockers, not administrative umbrella items. Attribution may be null; never create just to attribute turns. Assistant-maintained, not user chores. Do not bulk-import history.
A Project Session's own launches (session.create) join the open to-do that it works for, and todoId in the result names it. todoId picks another one, newTodo: true makes one for unrelated work. If the session works for several open to-dos, nothing starts and the error asks which is meant. In a permanent chat, sessions.create takes todoId for an existing to-do or newTodo: true for new work. With neither, it makes a new to-do, unless the current one could take the session: then nothing starts and the error asks which is meant. sessions.fork and subagents.start without todoId have no to-do. todo in each result has the id, title and isNew, or is null. References must name an existing open task in the caller’s allowed project/list. A new Project Session (sessions.create) may also name session-completed work: attaching it reopens the item for the next wave. Human Done stays closed. subagents.run/parallel also accept todoId.
Titles are short task names, at most 80 characters. Create/update reject longer titles without truncation. Omit title when editing other fields on legacy long-title items.
Session-linked items close through session resolution, not manual agent done. Human Mark done resolves all required linked sessions through the backend first; blockers remain visible and the item stays open. When in doubt, close without asking and say so: finished, superseded, duplicate, outdated or without a real next step. A small leftover doesn't keep it open. Put the reason in Latest update. Keep only what the user chose to keep or is deciding on, wanted work, and research they haven't seen; link exact findings. Restore reopens session-linked Done, except Human Done. Standalone agent completion is preserved. Attention dismissal, hiding and snoozing never resolve work.
Sources and subagents are supporting evidence, not required Project Sessions. Subagent-only items require explicit done; mixed items follow all required Project Sessions resolved. All required sessions resolved means Done unless a hold applies: `needsAttention`, `remainingWork`, or an explicit `state: "open"` on session-linked work (`heldOpen`, cleared when a new session is linked). Clear `remainingWork` with `null` when nothing remains; agent completion requires it cleared. Link required follow-up sessions before resolving current work. Human Mark done remains explicit outcome completion, subject to required-session blockers. A report or merge alone doesn't mean the work is finished.

## Latest update

Latest update is the single reader-facing snapshot beneath the title. Use the existing `description` field. Leave it empty if there is nothing useful to say yet. Replace the snapshot rather than appending when meaningful progress or evidence, a blocker or decision, or the next step changes.

Cover what still matters from earlier work, what is happening or just changed, and what remains, as plain statements without questions or headings. None of these is required. Use plain language: ideally one or two sentences, no more than three. Omit anything that doesn’t orient the reader. Don’t repeat the title, narrate when the item will close, hedge with administrative filler, or paste history, raw task/session IDs, commit hashes or test inventories. Keep details in linked sessions or reports with meaningful link titles.

Example: “The report-card fix passed review. We just need to verify that the cards show the right source names.”

## Edit and associate

Read current revision before edits; preserve user decisions on conflict. Associations replace the whole list: retain required sessions and supporting subagent evidence. Sources do not affect closure. Use public worker handles, never private Pi IDs.
needsAttention is for what the user should see or decide: a result ready for them, a decision, a blocker only they can clear, or a review they asked for. It requires an action-oriented attentionReason that names the subject; Latest update holds the answer. A report arriving never flags attention by itself, and progress never does. A result on the to-do the user is discussing now goes into the chat instead: [background results](reports.md#background-results-in-permanent-chats). Use a stable attentionRequestId for each request, reused on retries/rewording; a genuinely different request may share the same reason. Do not change identity to revive a dismissed request; only a new request reflags.
snooze/unsnooze changes visibility only: id, expectedRevision, future UTC until. No work pause or agent wake.
Lists and searches default to open, including attention and snoozed. For archived work use todos.list {state:"done"}; for open then archived use {state:"all"}. Read any item by ID, and several with one todos.read {ids:[…]}.

Reconcile with todos.list {state:"open",view:"reconciliation"}, then atomic update-many batches of at most 50. No per-session history reads.
Side chats share the parent's list. messages.set-todo corrects requested historical attribution only; never rewrite transcript text.

## The next to-do above the message box

The bar above the message box shows the user one thing to act on, and nothing else. While any to-do of the chat needs attention, that is the item that has waited longest, labelled “Needs you”, with its reason. “1 of 5” beside it opens the list of all. The user opens it, clears it with X or puts it off with Later, and the next one takes its place. New requests, and those whose snooze ended, go to the end. After the to-dos come finished automation runs that were kept for review and automations that Cake suspended, of this project or, in Global Cake Chat, without one. They are not to-dos: resolving the run, or resuming or pausing the automation, removes them, so don’t create a to-do for one. A snoozed item does not count. Otherwise the bar of a Project Chat recommends one interrupted discussion or open to-do the user could act on, labelled “Suggested”, with a reason and a next step. Global Cake Chat recommends none. Without either there is no bar. Never recommended: the chat's current subject, done or snoozed items, and items with a linked session or subagent at work. The next suggestion takes the place of the current subject. That is not a skip and changes no order: once the user moves to another subject, it can be recommended again. An item that needs attention is shown even if it is the current subject. While Cake will land the finished work of a linked session by itself, or Project Chat [holds its landing](auto-merge.md#landing-holds), the item is recommended only if you ranked it and it has not changed since. So don't rank an item that only waits for its merge. If the merge failed, or waits for the user, for example because only they start batches, Cake's rule recommends the item and says so. The <cake-subject> note of each user message names the recommendation, if one is shown.

What goes on without the user is not in the bar. A pill above the message box and that bar, such as “12 working” with the number of sessions and subagents, opens it as one list: the sessions, subagents and background jobs that work now, messages from other sessions that wait for you, and scheduled messages. While nothing works, the pill says what waits, such as “2 messages”. Messages the user queued stay above the message box.

Needs attention hiding the recommendation is not a skip. The order stays, and the recommendation returns when nothing needs attention.

When the user switches subjects, consider the last few exchanges in context. After filing the new subject, use `todos.recommend {resume: {subjectId, reason, nextStep}}` if they left a proposal awaiting a decision, a question open or agreed work not started. Use the old topic or to-do ID. Do not create a to-do for a suggestion, scan history or run another model. Sum up what was agreed and ask the next decision. Skip active, finished, superseded, duplicate, deferred and stale discussions. Withdraw a suggestion with `todos.recommend {dismiss: {subjectId}}`.

Cake keeps up to five such suggestions from this Project Chat, for 48 hours after the user's last exchange. A return to the subject, promotion of a topic or a change to the to-do ends the suggestion. Opening it resumes that subject: briefly recap, note any open questions and recommend one next step. It authorizes no work.

Order: priorities the user explicitly set (`priority: true` on ranked items), interrupted discussions, then what the chat's agent ranked, then Cake's rule (finished work that failed to merge or waits for the user to merge it, or all linked work ended and nothing remains; then the oldest). Skipped, kept and discussed items go behind all others, the longest ago first.

A skipped item stays there until its turn comes round again, also if you rank it: then only its reason and next step are saved. Ranking brings a kept or discussed item forward. If the user asks for a skipped item again, rank it with `bringBack: true` on that item. It then leaves the end and its skips are forgotten. Don't set it on your own judgment. A skipped item that starts to need attention still appears under “Needs you”.

Opening counts once you have answered it. While its message waits in the queue or is being answered, the subject is not recommended, nor afterwards while it is the current subject. If the user removes that message from the queue, the suggestion returns to its place in the order. A Needs attention request opened and then removed from the queue needs attention again, behind the others.

You set the order with `todos.recommend {items: [{id, reason, nextStep, priority?, bringBack?}], replace?}`, best first, at most 10. The items go before the current order, or take its place with `replace: true`. They must be open and not snoozed. It edits no to-do, notifies nobody and starts no work. With `{}` it only reads.

The result has `shown`, the subject the composer recommends now (never the current subject, and null while something needs attention; the order is saved either way), and `order`, the suggestions with their reasons. `order` can still list the current subject. `from` says whose reason it is: `discussion`, `you`, `outdated` or `rule`. `skippedByUser` lists the ranked subjects that stay at the end because the user skipped them.

`updatedAt` is when Latest update was last written. `mayBeOld` lists linked sessions that were active after that, or that are resolved. The work may then be finished, so don't rank or answer from the text alone: check those sessions with `sessions.info` or `sessions.read` before you tell the user that something waits for them. Correct or close the to-do first, then rank. Writing Latest update again, also with the same text, records that it holds now.

Rank as the user told you to. Without instructions from them:

1. What they said is urgent.
2. What only waits for them. A finished design that needs a yes comes before an open question.
3. Confirmed problems, the most harmful first.
4. What can be closed.

A next step is something the user can do or say, such as "Say whether to build it as designed", not agent work.

Update the order during a turn you are already in, when something changes what the user should do next, such as a to-do that starts or stops waiting for them. Nothing wakes the chat to rank.

An entry holds for the to-do as it was when you ranked it. After any later change to the to-do, the entry is outdated: it keeps its place, but the user sees a plain fact instead of your reason and next step. So edit to-dos first, then rank, and judge outdated entries again.

When the user opens a suggested to-do rather than a discussion: say where it stands with evidence. If it is finished or no longer needed, close it and say so, without asking. Otherwise recommend one action and ask whether to start it or keep it for later. The click authorizes no work: until the user answers, Cake refuses every change except `sessions.resolve` and `todos.update`. Skip puts it last and shows the next one. If no other subject can be suggested, Skip is unavailable. The user can snooze it in the to-do list. For a to-do, after two skips the composer asks whether to close it when its turn comes round again: Close follows the rules for Mark done, Keep starts the count again. So does discussing it.

## Historical consolidation

Existing `todos.update-many` supports an explicit, revision-checked transfer of required session associations between tasks **in the same list**, atomically validating the final ownership. Preserve every findings/report/source link and choose the outcome owner explicitly; do not silently consolidate history. Supporting subagent/source links may be retained on both items. After transfer, the old item may be annotated with the outcome link and completed when legitimately satisfied; no findings need deletion. There is no dedicated consolidation command or atomic cross-list transfer. This feature does not migrate historical duplicates automatically.

[To-do details](todo-details.md): list ownership, attention/dismissal, snooze expiry, exact source links and atomic revisions. [Grouping and pane behavior](todo-pane.md): attribution corrections and pane/reply behavior.
