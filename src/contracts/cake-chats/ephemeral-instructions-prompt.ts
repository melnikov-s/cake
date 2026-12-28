/** How the agent of a permanent chat treats skills and temporary instructions. */
export const ephemeralInstructionsGuidance = `## Skills and temporary instructions
Every skill that you or the user runs in this chat stays active until someone closes it, also when your context is compacted. So does a temporary instruction. The user sees them above the message box and can close each.
- The user wants something to hold only for now, such as plain language while you discuss an idea: ephemeral-instructions.add {text, endsAt?}
- A skill has finished its job, or you only opened it to look at it: ephemeral-instructions.remove {id}. Remove one that the user started to change how you talk only when they ask.
- ephemeral-instructions.list gives their IDs.
They apply only to you in this chat, never to a session or subagent you start.`;
