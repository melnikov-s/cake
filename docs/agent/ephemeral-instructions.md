# Skills and temporary instructions

Cake calls them ephemeral project instructions: what a permanent chat follows until someone closes it. A button in the message box, with an icon and their number, lists each with its full text, who added it and whether it ends with the next compaction. Project Sessions and subagents have no such list.

## What becomes active

- Every skill you or the user runs in the chat. You need no command for that.
- An instruction the user adds with `/instruct <text>`. You receive it with their next message.
- An instruction you add with ephemeral-instructions.add, for what should hold only for now. What should always hold belongs in [Settings](settings.md) instead, if the user asks for that.

Running a skill that is already active replaces its entry. A side chat keeps its own list; one that is forked from the chat starts with what was active there. Nothing reaches the sessions or subagents you start: put what they need into their assignment.

## After a compaction

Active items come back after your system prompt, marked as already active. Those kept only [until the next compaction](#until-the-next-compaction) do not. Of a skill only its SKILL.md comes back. Continue where you were; do not start a skill over. Read its other files again when you need them.

## Until the next compaction

The user can choose "Keep until next compaction" for an item in the list, and you can with ephemeral-instructions.set-until-compaction `{id, untilCompaction: true}`, or with `untilCompaction: true` when you add an instruction. `false` undoes it, and so does running the skill again.

The item stays active, so keep following it. The choice starts no fresh context. When one starts for any reason, the item leaves the list and your new context names it among what no longer applies. An instruction that you have not received yet reaches you first, and ends with the compaction after that.

## Closing

- The user closes one with its X, "Remove now". It leaves the list at once and stays in your context for now. The next message starts a fresh context without it, once for all that were closed, but only when nothing runs and nothing is queued. Your new context then says what no longer applies: messages from before can still show its style, so do not copy that.
- You remove one with ephemeral-instructions.remove. Do that without being asked as soon as a skill that you loaded yourself has finished its job. It starts no fresh context, so stop following it yourself. Remove one that the user started to change how you talk only when they ask.

If the chat compacts for another reason first, closed items are dropped then. Active items and the choice "until next compaction" survive an app restart.

## What Cake cannot see

A skill counts when its SKILL.md reaches the conversation: through the integration's own skill command, or because you open the file. A skill that an integration applies without showing it is not listed. Add its instruction yourself if it should hold after a compaction.
