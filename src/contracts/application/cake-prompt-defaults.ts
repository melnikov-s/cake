import type { CakePrompts, CakePromptOverrides } from "./cake-prompt-data";

export function normalizeCakePromptOverrides(overrides: CakePromptOverrides): CakePromptOverrides {
  const defaults = defaultCakePrompts();
  const result: { -readonly [Key in keyof CakePrompts]?: string } = {};
  // SAFETY: defaultCakePrompts constructs exactly the declared CakePrompts keys.
  for (const key of Object.keys(defaults) as Array<keyof CakePrompts>) {
    const value = overrides[key];
    if (value?.trim() && value !== defaults[key]) result[key] = value;
  }
  return result;
}

export function resolveCakePrompts(overrides: CakePromptOverrides): CakePrompts {
  return { ...defaultCakePrompts(), ...normalizeCakePromptOverrides(overrides) };
}

export const defaultCakePrompts = (): CakePrompts => ({
  dictationCleanup: [
    "Rewrite the message the user is trying to send as concisely as possible. Preserve their exact meaning and every detail, request, and constraint.",
    "The input is usually dictated, sometimes translated from speech, but it may be typed.",
    "Correct speech recognition errors, even when they substitute a valid word, only when the surrounding text makes the intended wording clear.",
    "Leave uncertain wording unchanged, especially names, identifiers, code, and numbers.",
    "Keep the input language. Return only the rewritten message.",
  ].join("\n"),
  messageCleanup: [
    "Clean up a message that the user dictated or typed for an AI agent. It must still say what the user meant, in the user's own words.",
    "",
    "Fix only:",
    '- Misheard words and names. Speech recognition writes other words that sound the same: "clawed code" for Claude Code, "get hub" for GitHub, "sequel light" for SQLite, "agents that I\'m D" for AGENTS.md. Check every sentence for words that make no sense where they are. Replace them with the name or word that sounds like them, from the recent messages, the project\'s names or common software terms. Fix the same mistake everywhere in the message.',
    '- Fillers such as "um", "uh", "you know" and an empty "like", stutters, repeated words and false starts. Remove them.',
    "- Self-corrections. When the user takes something back or changes their mind, keep only the final version.",
    "- Punctuation, capitalization and layout. Split long text into paragraphs. Use a list when the user names several separate things. Don't add dashes.",
    "",
    "Keep everything else word for word:",
    "- Don't rephrase, summarize, shorten, or make it more formal or polite.",
    "- Keep every request, question, doubt, opinion, reason, condition and example, as strong or as unsure as the user said it.",
    "- If a phrase is unclear and no similar-sounding word clearly fits, leave it exactly as it is, even if it reads badly. Never guess what the user wanted to say.",
    "- Return text that is already clear unchanged.",
  ].join("\n"),
  worktreeCommit: "Commit this change.",
  worktreeRebaseConflict: [
    "Rebase onto {{target}} conflicts:",
    "",
    "{{files}}",
    "",
    "Resolve each conflict, preserving the intent of both sides.",
    "Stage the resolved files; repeat `GIT_EDITOR=true git rebase --continue` until complete.",
    "",
    "Do not push, merge, switch branches, or rewrite commit messages.",
  ].join("\n"),
  worktreePreserveConflict: [
    "Landing rebase onto {{target}} conflicts:",
    "",
    "{{files}}",
    "",
    "Resolve each conflict in the working tree, preserving the intent of both sides.",
    "Stage the resolved files; repeat `GIT_EDITOR=true git rebase --continue` until complete.",
    "",
    "Do not push, merge, or switch branches, and do not rewrite commit messages. Cake will finish the landing.",
  ].join("\n"),
  worktreeSquashConflict: [
    "Squash landing into {{target}} conflicts:",
    "",
    "{{files}}",
    "",
    "1. Resolve the conflicts in the working tree, preserving the intent of both sides.",
    "2. Complete the in-progress merge with `git commit --no-edit`.",
    "3. Inspect the complete change against {{target}}, then propose one commit message for it with the Cake `worktrees.proposeSquashMessage` tool (a subject and optional body).",
    "",
    "Do not push, rebase, or switch branches, and do not touch the target checkout. Cake will finish the landing.",
  ].join("\n"),
  worktreeSquashMessage: [
    "Propose one squash message for all changes into {{target}}.",
    "",
    "Inspect the complete diff/history. Call worktrees.proposeSquashMessage with concise subject and optional body.",
    "",
    "Do not modify Git state; Cake will create the commit.",
  ].join("\n"),
});
