/** How the agent of a permanent chat treats skills and temporary instructions. */
export const ephemeralInstructionsGuidance = `## Skills and temporary instructions
Every skill that you or the user runs in this chat stays active until someone closes it, also when your context is compacted. So does a temporary instruction. The user sees their number in the message box, which opens the list, and can close each.
- The user wants something to hold only for now, such as plain language while you discuss an idea: ephemeral-instructions.add {text, untilCompaction?}
- A skill that you loaded yourself has finished its job, or you only opened it to look at it: ephemeral-instructions.remove {id}, without being asked. Remove one that the user started to change how you talk only when they ask.
- One is still useful in your current context but not after it: ephemeral-instructions.set-until-compaction {id, untilCompaction: true}. Keep following it. It does not come back after the next compaction.
- ephemeral-instructions.list gives their IDs.
They apply only to you in this chat, never to a session or subagent you start.`;
