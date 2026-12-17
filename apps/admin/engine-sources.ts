/**
 * A hash of the rules engine's source, worked out as the page is built. The page records which of a
 * brand's products don't have an ingredient, so it doesn't read them all again each time it opens; an
 * engine that reads lists differently can find it after all, so a changed engine looks at them again
 * (judgedWith in src/model/brand-news.ts).
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SOURCE = join(import.meta.dirname, '../../packages/engine/src');

export function engineSources(dir: string = SOURCE): string {
  const hash = createHash('sha256');
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .sort();
  for (const file of files) {
    // The same on Windows, where git can give files other line ends.
    hash.update(`${file}\n${readFileSync(join(dir, file), 'utf8').replaceAll('\r\n', '\n')}\n`);
  }
  return hash.digest('hex').slice(0, 16);
}
