/** Renaming several layers at once, with Figma's tokens. Pure. */

export interface RenameRule {
  /** A regular expression; what isn't one is looked for as typed. Empty: the whole name. */
  match: string;
  to: string;
  /** Number the first layer gets for `$n`. */
  start: number;
}

function matcher(text: string): RegExp | null {
  if (!text) return null;
  try {
    return new RegExp(text, 'g');
  } catch {
    return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
  }
}

/**
 * New names for a list of layers. In `to`: `$&` is the matched name, `$1`… its groups, `$n` counts up and `$N`
 * counts down (repeat the letter for leading zeros: `$nnn` is 001). An empty `to` leaves the names alone.
 */
export function renameAll(names: readonly string[], rule: RenameRule): string[] {
  if (!rule.to && !rule.match) return [...names];
  const re = matcher(rule.match);
  return names.map((name, i) => {
    const up = String(rule.start + i);
    const down = String(rule.start + names.length - 1 - i);
    const to = rule.to.replace(/\$(n+|N+)/g, (_m, t: string) => (t[0] === 'n' ? up : down).padStart(t.length, '0'));
    // A function for the whole name: `$&` in it means the old name, and nothing else is special.
    const next = re ? name.replace(re, to) : to.replace(/\$&/g, () => name);
    return next.trim() || name;
  });
}
