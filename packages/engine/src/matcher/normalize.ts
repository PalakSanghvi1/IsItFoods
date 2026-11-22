/** One word of label text. `norm` is what matching compares; `raw` is the word as printed. */
export interface Token {
  norm: string;
  raw: string;
}

/** British and older spellings, after plurals are removed. */
const SPELLINGS: Record<string, string> = {
  flavour: 'flavor',
  flavouring: 'flavoring',
  colour: 'color',
  colouring: 'coloring',
  fibre: 'fiber',
  yoghurt: 'yogurt',
  yoghourt: 'yogurt',
  aluminium: 'aluminum',
  glycerine: 'glycerin',
  gelatine: 'gelatin',
  savoury: 'savory',
  liquorice: 'licorice',
  chile: 'chili',
  // Not "chilli": on Indian labels "chilli powder" is plain ground chilli, while US "chili powder"
  // is a blend that can have garlic and onion (decided 2026-11-22).
  vit: 'vitamin',
  // Common misspellings and lost characters on labels.
  tumeric: 'turmeric',
  carmel: 'caramel',
  jalapeo: 'jalapeno',
  oleoreson: 'oleoresin',
  natue: 'nature',
};

/** Single letters joined by periods: "M.S.G." is "MSG". */
const DOTTED_ABBREVIATION = /\b[a-z](?:\.[a-z])+\b\.?/gi;

const E_NUMBER = /^\d{3,4}[a-z]?$/i;
const JOINED_INS = /^ins(\d{3,4}[a-z]?)$/;

/**
 * Splits label text into words, normalized so that spelling differences don't block a match:
 * case, accents, apostrophes, hyphens, simple plurals, British spellings, dotted abbreviations
 * ("M.S.G."), and E-number formats ("E 471", "E-471", "INS 471" and "E471" are all `e471`).
 */
export function tokenize(text: string): Token[] {
  const words = text
    // Before NFKD, which would turn "Blend™" into "BlendTM".
    .replace(/[™®©]/g, ' ')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’‘`]/g, '')
    .replace(DOTTED_ABBREVIATION, (m) => m.replace(/\./g, ''))
    .replace(/&/g, ' and ')
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w !== '');

  const tokens: Token[] = [];
  for (let i = 0; i < words.length; i++) {
    const raw = words[i]!;
    const lower = raw.toLowerCase();
    const next = words[i + 1];
    if ((lower === 'e' || lower === 'ins') && next !== undefined && E_NUMBER.test(next)) {
      tokens.push({ norm: `e${next.toLowerCase()}`, raw: `${raw} ${next}` });
      i++;
      continue;
    }
    const ins = JOINED_INS.exec(lower);
    tokens.push({ norm: ins ? `e${ins[1]}` : normalizeWord(lower), raw });
  }
  return tokens;
}

/** The normalized form of a whole phrase, e.g. "Mono- & Diglycerides" is "mono and diglyceride". */
export function phraseKey(text: string): string {
  return tokenize(text)
    .map((t) => t.norm)
    .join(' ');
}

/** A bare number like "471" or "472e", which on a label means an E-number. */
export function isBareENumber(text: string): boolean {
  return E_NUMBER.test(text.trim());
}

function normalizeWord(word: string): string {
  if (/\d/.test(word)) return word;
  let w = word.length > 3 ? singular(word) : word;
  w = w
    .replace(/sulph/, 'sulf')
    .replace(/ised$/, 'ized')
    .replace(/iser$/, 'izer')
    .replace(/ysed$/, 'yzed')
    .replace(/yse$/, 'yze');
  w = SPELLINGS[w] ?? w;
  // Fold "berry"/"berries" and "cookie"/"cookies" into one form.
  return w.replace(/(?:ie|y)$/, 'i');
}

function singular(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (/(?:ch|sh|x|ss)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('oes')) return w.slice(0, -2);
  if (w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}
