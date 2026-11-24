/** The words two lists share, and those only one has, in order. Plain and tested. */
export interface DiffPart {
  text: string;
  /** Null for words both have. */
  only: 'before' | 'after' | null;
}

/** Past this many words, the lists are shown as they are: comparing them takes words × words. */
const MAX_WORDS = 1500;

export function diffWords(before: string, after: string): DiffPart[] {
  const a = words(before);
  const b = words(after);
  if (a.length > MAX_WORDS || b.length > MAX_WORDS) {
    return [
      { text: before, only: 'before' },
      { text: after, only: 'after' },
    ];
  }
  // same[i][j]: the most words a from i and b from j share in order.
  const same = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      same[i]![j] =
        a[i]!.trim() === b[j]!.trim()
          ? same[i + 1]![j + 1]! + 1
          : Math.max(same[i + 1]![j]!, same[i]![j + 1]!);
    }
  }
  const parts: DiffPart[] = [];
  const add = (text: string, only: DiffPart['only']) => {
    const last = parts.at(-1);
    if (last?.only === only) last.text += text;
    else parts.push({ text, only });
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i]!.trim() === b[j]!.trim()) {
      add(b[j]!, null);
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && same[i + 1]![j]! >= same[i]![j + 1]!)) {
      add(a[i++]!, 'before');
    } else {
      add(b[j++]!, 'after');
    }
  }
  return parts;
}

/** Words and punctuation, each with the spaces after it. */
function words(text: string): string[] {
  return text.match(/(?:[\p{L}\p{N}]+|[^\p{L}\p{N}\s])\s*/gu) ?? [];
}
