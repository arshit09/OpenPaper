/** What can be typed in a number field: sums, changes to the current value, and steps with the arrow keys. Pure. */

const VALUE = /^(-?(?:\d+\.?\d*|\.\d+))([a-z%]*)$/i;

/** Splits `12.5px` into its number and unit; null for anything else. */
export function splitValue(text: string): { n: number; unit: string } | null {
  const m = VALUE.exec(text.trim());
  return m ? { n: Number(m[1]), unit: m[2]! } : null;
}

const tidyNumber = (n: number) => String(Math.round(n * 1000) / 1000 || 0);

/** `+ - * / ^` and brackets over numbers (a `px` or `%` after one is allowed). Null when it isn't a sum. */
export function calculate(text: string): number | null {
  const tokens = text.replace(/\s+/g, '').match(/(?:\d+\.?\d*|\.\d+)(?:px|%|deg|em)?|[-+*/^()]/gi);
  if (!tokens || tokens.join('') !== text.replace(/\s+/g, '')) return null;
  let i = 0;
  const factor = (): number => {
    const t = tokens[i++];
    if (t === '-') return -factor();
    if (t === '+') return factor();
    let n: number;
    if (t === '(') {
      n = sum();
      if (tokens[i++] !== ')') throw new Error('unbalanced');
    } else {
      n = parseFloat(t ?? '');
      if (Number.isNaN(n)) throw new Error('not a number');
    }
    if (tokens[i] === '^') {
      i++;
      n = n ** factor();
    }
    return n;
  };
  const product = (): number => {
    let n = factor();
    while (tokens[i] === '*' || tokens[i] === '/') n = tokens[i++] === '*' ? n * factor() : n / factor();
    return n;
  };
  const sum = (): number => {
    let n = product();
    while (tokens[i] === '+' || tokens[i] === '-') n = tokens[i++] === '+' ? n + product() : n - product();
    return n;
  };
  try {
    const n = sum();
    return i === tokens.length && Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/**
 * The value a field gets from what was typed. `100+20` is worked out; `+10`, `*2` and `/2` change the current
 * value (`Mixed*2` too, so several layers each change from their own); anything else is kept as typed.
 */
export function readEntry(typed: string, current: string | undefined, unit: string): string {
  const text = typed.trim();
  const now = splitValue(current ?? '');
  const change = /^(?:mixed\s*([-+*/])|([+*/]))\s*(.+)$/i.exec(text);
  if (change) {
    const n = calculate(`${tidyNumber(now?.n ?? 0).replace(/^-(.*)$/, '(-$1)')}${change[1] ?? change[2]}(${change[3]})`);
    return n === null ? (current ?? '') : `${tidyNumber(n)}${now?.unit || unit}`;
  }
  const plain = splitValue(text);
  if (plain) return plain.unit ? text : `${tidyNumber(plain.n)}${unit}`;
  if (!/[-+*/^(]/.test(text)) return text;
  const n = calculate(text);
  if (n === null) return text;
  return `${tidyNumber(n)}${/(px|%|deg|em)/i.exec(text)?.[1] ?? unit}`;
}

/** The value one arrow key press (or `steps` pixels of dragging) away; null when there's no number to change. */
export function stepValue(current: string | undefined, steps: number, step: number, unit: string, min = -Infinity, max = Infinity): string | null {
  const now = current?.trim() ? splitValue(current) : { n: 0, unit };
  if (!now) return null;
  const n = Math.min(max, Math.max(min, now.n + steps * step));
  return `${tidyNumber(n)}${now.unit || unit}`;
}
