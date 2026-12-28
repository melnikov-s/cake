/**
 * Innermost first. `roots` are the ways a stack can write Cake's own directory, each with a slash
 * at its end. Without one, only places in Node are kept.
 */
export function ownCode(stack: string, roots: readonly string[]): string[];
