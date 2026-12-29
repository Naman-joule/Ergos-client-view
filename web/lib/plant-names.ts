// Plant names for tight spaces. Pure, so client components and the node:test suite can load it.

/** Plant names without the first word they all share, as in "HALDIRAM A11", "Haldiram 155" → "A11", "155". */
export function shortNames(names: string[]): string[] {
  const words = names.map((n) => n.trim().split(/\s+/));
  const first = words[0]?.[0]?.toLowerCase();
  return words.every((w) => w.length > 1 && w[0]!.toLowerCase() === first) ? words.map((w) => w.slice(1).join(' ')) : names;
}
