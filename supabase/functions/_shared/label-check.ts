/**
 * Whether a read of a label photo can be trusted (docs/architecture.md, "Reading label photos").
 * A read is in doubt when Claude failed, found no list, said part of it was unreadable, gave text
 * whose brackets don't balance, or gave text that doesn't match the phone's own reading of the
 * label (its OCR text). A read in doubt goes to Sonnet, and then to the shopper as a request for a
 * clearer photo; it's never stored.
 *
 * The comparison with the OCR text catches what Claude doesn't flag: an ingredient it left out or
 * added. It lines the two texts up word by word, allowing for the small misreads OCR makes, and
 * looks at the stretches where they differ, inside the part of the OCR text the read covers (the
 * rest of the package, like the nutrition panel, doesn't count). The tolerances are a starting
 * point, to be tuned against real phone OCR in step 4.6.
 *
 * No imports, so both Node and Deno can load it.
 */

export interface ReadToCheck {
  found: boolean;
  text: string;
  unreadable: string[];
}

export type Doubt = 'failed' | 'no_list' | 'unreadable' | 'unbalanced' | 'ocr_mismatch';

export interface OcrComparison {
  /** False when too little of the read appears in the OCR text to compare them, so it's skipped. */
  usable: boolean;
  /** Words in the OCR text, inside the stretch the read covers, that the read doesn't have. */
  missing: string[];
  /** Words in the read that the OCR text doesn't have. */
  extra: string[];
}

export interface ReadCheck {
  doubts: Doubt[];
  /** Null when there was no OCR text to compare with. */
  ocr: OcrComparison | null;
}

/** At least this share of the read's words must appear in the OCR text for the comparison to count. */
const MIN_OCR_COVERAGE = 0.5;

export function checkRead(read: ReadToCheck | null, ocrText?: string | null): ReadCheck {
  if (!read) return { doubts: ['failed'], ocr: null };
  if (!read.found) return { doubts: ['no_list'], ocr: null };
  const doubts: Doubt[] = [];
  if (read.unreadable.length > 0) doubts.push('unreadable');
  if (!bracketsBalance(read.text)) doubts.push('unbalanced');
  const ocr = ocrText && ocrText.trim() ? compareWithOcr(read.text, ocrText) : null;
  if (ocr?.usable && (ocr.missing.length > 0 || ocr.extra.length > 0)) doubts.push('ocr_mismatch');
  return { doubts, ocr };
}

/** Every bracket closes, in order. Round, square and curly brackets all count as one kind. */
export function bracketsBalance(text: string): boolean {
  let depth = 0;
  for (const c of text) {
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

export function compareWithOcr(readText: string, ocrText: string): OcrComparison {
  const read = words(readText);
  const ocr = words(ocrText);
  const pairs = align(read, ocr);
  if (read.length === 0 || pairs.length < read.length * MIN_OCR_COVERAGE) {
    return { usable: false, missing: [], extra: [] };
  }

  const missing: string[] = [];
  const extra: string[] = [];
  // The stretches between matched words: before the first, between each pair, and after the last.
  // OCR words before the first match and after the last are the rest of the package.
  const anchors = [{ r: -1, o: pairs[0]!.o }, ...pairs, { r: read.length, o: pairs.at(-1)!.o }];
  for (let k = 0; k + 1 < anchors.length; k++) {
    const from = anchors[k]!;
    const to = anchors[k + 1]!;
    const readGap = read.slice(from.r + 1, to.r);
    const ocrGap = ocr.slice(from.o + 1, Math.max(from.o + 1, to.o));
    if (readGap.length === 0 && ocrGap.length === 0) continue;
    const r = readGap.join('');
    const o = ocrGap.join('');
    // The same letters split or joined differently, or a small misread: fine.
    if (
      r.length > 0 &&
      o.length > 0 &&
      distance(r, o) <= Math.max(1, Math.floor(Math.max(r.length, o.length) / 6))
    ) {
      continue;
    }
    // A stray mark or two letters of noise: fine.
    if (r.length < 3 && o.length < 3) continue;
    if (r.length >= 3) extra.push(readGap.join(' '));
    if (o.length >= 3) missing.push(ocrGap.join(' '));
  }
  return { usable: true, missing, extra };
}

/** Lowercase words without accents, split at anything that isn't a letter or a digit. */
function words(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Two words are the same if they're equal, or differ by a letter (two in long words), as OCR misreads do. */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const shorter = Math.min(a.length, b.length);
  if (shorter < 4 || Math.abs(a.length - b.length) > 2) return false;
  return distance(a, b) <= (shorter >= 8 ? 2 : 1);
}

/**
 * Lines the read up with the OCR text, word by word: matched words score, and words skipped on
 * either side cost, except OCR words before and after the read (the rest of the package). The
 * cost keeps the match from stretching across the package to reach a repeated word, like
 * "organic" in the product name. Returns the matched pairs (read index, OCR index), in order.
 */
function align(read: string[], ocr: string[]): { r: number; o: number }[] {
  const n = read.length;
  const m = ocr.length;
  if (n === 0 || m === 0) return [];
  // Compare each distinct pair of words once.
  const readIds = ids(read);
  const ocrIds = ids(ocr);
  const readWords = [...new Set(read)];
  const ocrWords = [...new Set(ocr)];
  const same = readWords.map((a) => ocrWords.map((b) => sameWord(a, b)));

  const MATCH = 2;
  const SKIP = -1;
  const score = new Int32Array((n + 1) * (m + 1));
  // How each cell was reached: 1 a match, 2 a skipped read word, 3 a skipped OCR word.
  const move = new Uint8Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = 1; i <= n; i++) {
    score[at(i, 0)] = i * SKIP;
    move[at(i, 0)] = 2;
  }
  // Row 0 stays 0: OCR words before the read are free.
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      let best = score[at(i - 1, j)]! + SKIP;
      let how = 2;
      const skipOcr = score[at(i, j - 1)]! + SKIP;
      if (skipOcr > best) {
        best = skipOcr;
        how = 3;
      }
      if (same[readIds[i - 1]!]![ocrIds[j - 1]!]) {
        const matched = score[at(i - 1, j - 1)]! + MATCH;
        if (matched >= best) {
          best = matched;
          how = 1;
        }
      }
      score[at(i, j)] = best;
      move[at(i, j)] = how;
    }
  }
  // OCR words after the read are free too: end wherever the last row scores best.
  let j = 0;
  for (let k = 1; k <= m; k++) if (score[at(n, k)]! > score[at(n, j)]!) j = k;
  const pairs: { r: number; o: number }[] = [];
  let i = n;
  while (i > 0 && j > 0) {
    const how = move[at(i, j)];
    if (how === 1) {
      pairs.push({ r: i - 1, o: j - 1 });
      i--;
      j--;
    } else if (how === 2) i--;
    else j--;
  }
  return pairs.reverse();
}

function ids(list: string[]): number[] {
  const seen = new Map<string, number>();
  return list.map((w) => {
    let id = seen.get(w);
    if (id === undefined) seen.set(w, (id = seen.size));
    return id;
  });
}

/** Levenshtein distance. */
function distance(a: string, b: string): number {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length]!;
}
