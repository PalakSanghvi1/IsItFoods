import { describe, expect, it } from 'vitest';
import { handleSubmitCorrection, type Deps, type StoreArgs } from './handler.ts';
import { TINY_JPEG as JPEG } from './test-images.ts';

const USER = '00000000-0000-0000-0000-00000000000a';
const REQUEST = '11111111-2222-4333-8444-555555555555';

function world() {
  let uses = 0;
  const bucket = new Map<string, Uint8Array>();
  const rows: { id: string; args: StoreArgs }[] = [];
  const deps: Deps = {
    verifyShopper: async () => USER,
    loadSources: async () => null,
    findStored: async () =>
      rows[0] ? { submission_id: rows[0].id, status: 'pending', direction: null } : null,
    useQuota: async () => ({ ok: true, quota: { used: ++uses } }),
    uploadPhoto: async (path, bytes) => {
      if (bucket.has(path)) return 'exists';
      bucket.set(path, bytes);
      return 'stored';
    },
    removePhoto: async (path) => void bucket.delete(path),
    storeSubmission: async (args) => {
      const repeat = rows.length > 0;
      if (!repeat) rows.push({ id: 'sub-1', args });
      return {
        ok: true,
        result: { submission_id: rows[0]!.id, status: 'pending', direction: null, repeat },
      };
    },
    startPreCheck: () => {},
  };
  return { deps, bucket, rows, uses: () => uses };
}
const send = (deps: Deps) => {
  const form = new FormData();
  form.set('request_id', REQUEST);
  form.set('barcode', '0 12345 67890 5');
  form.set('label_fingerprint', 'v2:0123456789abcdef');
  form.set('scope', 'product');
  form.set('note', 'The maker replied.');
  form.set('photo', new Blob([JPEG], { type: 'image/jpeg' }));
  return handleSubmitCorrection(
    new Request('http://localhost/x', { method: 'POST', body: form }),
    deps,
  );
};
/** Everyone who waits goes on once `n` have arrived. */
function meeting(n: number) {
  let open: () => void;
  const all = new Promise<void>((r) => (open = r));
  return () => {
    if (--n === 0) open();
    return all;
  };
}

describe('two tries of the same request at the same moment (reproduction)', () => {
  it('use the quota once', async () => {
    const w = world();
    const meet = meeting(2);
    const deps: Deps = {
      ...w.deps,
      findStored: async (...a) => {
        const found = await w.deps.findStored(...a);
        await meet();
        return found;
      },
    };
    const [a, b] = await Promise.all([send(deps), send(deps)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(w.rows).toHaveLength(1);
    expect(w.uses()).toBe(1);
  });

  it('leave the photo the stored suggestion points to', async () => {
    const w = world();
    // A puts its photo there, then waits while B finds it, and stores the suggestion first.
    let aUploaded!: () => void, bDone!: () => void;
    const afterUpload = new Promise<void>((r) => (aUploaded = r));
    const afterB = new Promise<void>((r) => (bDone = r));
    const a = send({
      ...w.deps,
      storeSubmission: async (args) => {
        aUploaded();
        await afterB;
        return w.deps.storeSubmission(args);
      },
    });
    await afterUpload;
    const b = await send(w.deps);
    bDone();
    expect([(await a).status, b.status]).toEqual([200, 200]);
    expect(w.rows).toHaveLength(1);
    expect([...w.bucket.keys()]).toContain(w.rows[0]!.args.file_path);
  });
});
