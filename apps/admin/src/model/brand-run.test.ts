import { describe, expect, it } from 'vitest';
import { draftsKey, labelFingerprint } from '@isitfoods/engine';
import { BRAND, CHEESE, product } from './brand-fixtures.ts';
import { storedRule, type Judged } from './brand-rule.ts';
import {
  approvalOf,
  batchesOf,
  checkAgain,
  newRun,
  runApproval,
  Stopped,
  whyNot,
  type Approval,
  type Progress,
  type RunRequests,
  type ToCheck,
} from './brand-run.ts';

const code = (n: number) => `0009999${String(n).padStart(7, '0')}`;
const key = (n: number) => n.toString(16).padStart(16, '0');
const choose = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    barcode: code(i),
    key: key(i),
    statement: `The enzymes come only from microbes. On the list: ${i % 3}.`,
  }));
const APPROVAL: Approval = {
  stated: storedRule(BRAND),
  exceptions: [{ words: 'Reserve', why: 'evidence', note: 'Named.' }],
  chosen: choose(120),
  leftOut: [code(900), code(901)],
  opened: true,
  note: null,
};

/** The function and the database, as far as a run sees them. */
class Backend implements RunRequests {
  drafts_ = new Map<string, string>();
  active = new Map<string, string>();
  done = new Map<string, { rule_ids: string[]; refused: { barcode: string; why: string }[] }>();
  written = new Map<string, string>();
  calls: string[] = [];
  outcomes = new Map<string, string>();
  whys = new Map<string, string>();
  refusedLater: { barcode: string; why: string }[] = [];
  /** Throws before or after this call, counting from 1: after it, the work was done. */
  fail: { call: number; when: 'before' | 'after'; error?: unknown } | null = null;

  private async answering<T>(name: string, work: () => T): Promise<T> {
    this.calls.push(name);
    const failing = this.fail?.call === this.calls.length ? this.fail : null;
    if (failing?.when === 'before') throw failing.error ?? new Error('No answer.');
    const result = work();
    if (failing) throw failing.error ?? new Error('No answer.');
    return result;
  }
  write: RunRequests['write'] = (sent) =>
    this.answering('write', () => {
      const id = this.written.get(sent.request_id) ?? `rule-${this.written.size + 1}`;
      this.written.set(sent.request_id, id);
      return { brand_rule_id: id };
    });
  store: RunRequests['store'] = (sent) =>
    this.answering(`store ${sent.members.length}+${sent.left_out.length}`, () => ({
      products: sent.members.map((m) => {
        const outcome =
          this.outcomes.get(m.barcode) ?? (this.drafts_.has(m.barcode) ? 'again' : 'stored');
        if (outcome === 'stored' || outcome === 'again') this.drafts_.set(m.barcode, m.key);
        else this.drafts_.delete(m.barcode);
        const why = this.whys.get(m.barcode);
        return { barcode: m.barcode, outcome, ...(why !== undefined && { why }) };
      }),
    }));
  drafts: RunRequests['drafts'] = () =>
    this.answering('drafts', () => [...this.drafts_.keys()].map((barcode) => ({ barcode })));
  drop: RunRequests['drop'] = (_, barcodes) =>
    this.answering(`drop ${barcodes.join()}`, () => barcodes.map((b) => this.drafts_.delete(b)));
  away: string[] = [];
  /** Products whose list changed since they were looked at. */
  changedSince: string[] = [];
  putAway: RunRequests['putAway'] = (_, products) =>
    this.answering(`put away ${products.length}`, () => {
      const codes = products.map((p) => p.barcode);
      this.away.push(...codes.filter((c) => !this.changedSince.includes(c)));
      return { changed: codes.filter((c) => this.changedSince.includes(c)) };
    });
  activate: RunRequests['activate'] = (sent) =>
    this.answering('activate', () => {
      const earlier = this.done.get(sent.request_id);
      if (earlier) return earlier;
      const now = draftsKey([...this.drafts_].map(([barcode, k]) => ({ barcode, key: k })));
      if (now !== sent.drafts) throw Object.assign(new Error('Look again.'), { refused: true });
      const gone = new Set(this.refusedLater.map((r) => r.barcode));
      for (const [b, k] of this.drafts_) if (!gone.has(b)) this.active.set(b, k);
      this.drafts_.clear();
      const result = { rule_ids: [...this.active.keys()], refused: this.refusedLater };
      this.done.set(sent.request_id, result);
      return result;
    });
}

function runner(backend: Backend, approval = APPROVAL, brandRuleId: string | null = null) {
  let next = 0;
  const id = () => `id-${next++}`;
  const state = newRun(brandRuleId, id);
  const said: Progress[] = [];
  let stopped = false;
  return {
    state,
    said,
    stop: () => (stopped = true),
    go: (changed: Partial<Approval> = {}) =>
      runApproval({ ...approval, ...changed }, state, backend, {
        id,
        progress: (p) => said.push(p),
        stopped: () => stopped,
      }),
  };
}

describe('the requests that store the products', () => {
  it('hold at most 50 each, those left out first', () => {
    const batches = batchesOf(choose(120), [code(900)]);
    expect(batches.map((b) => [b.members.length, b.left_out.length])).toEqual([
      [0, 1],
      [50, 0],
      [50, 0],
      [20, 0],
    ]);
    expect(batches[1]!.confirmed).toHaveLength(3);
    expect(batches.flatMap((b) => b.members.map((m) => m.barcode))).toEqual(
      choose(120).map((c) => c.barcode),
    );
  });

  it('leave out at most 500 each', () => {
    const out = Array.from({ length: 1001 }, (_, i) => code(i));
    expect(batchesOf([], out).map((b) => b.left_out.length)).toEqual([500, 500, 1]);
  });

  it('fit in what the function takes, however long the statements are', () => {
    const long = choose(50).map((c, i) => ({
      ...c,
      statement: `${i} ${'a “cheese” '.repeat(400)}`,
    }));
    const batches = batchesOf(long, []);
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) {
      expect(JSON.stringify(b).length).toBeLessThan(90_000);
      expect(b.confirmed).toEqual(
        long.filter((c) => b.members.some((m) => m.barcode === c.barcode)).map((c) => c.statement),
      );
    }
  });
});

describe('a run', () => {
  it('writes it, stores its products one batch at a time, and makes them count together', async () => {
    const backend = new Backend();
    const { go, said } = runner(backend);
    expect(await go()).toMatchObject({
      brandRuleId: 'rule-1',
      active: true,
      covered: 120,
      not: [],
    });
    expect(backend.calls).toEqual([
      'write',
      'store 0+2',
      'store 50+0',
      'store 50+0',
      'store 20+0',
      'drafts',
      'activate',
    ]);
    expect(said.at(-1)).toEqual({ sent: 120, of: 120 });
  });

  it('leaves products that weren’t stored out of what it makes count, and says why', async () => {
    const backend = new Backend();
    backend.outcomes.set(code(3), 'changed').set(code(60), 'has_rule');
    // Left out by an earlier try, say: the function answers why apart.
    backend.outcomes.set(code(61), 'not_taken_in');
    backend.whys.set(code(61), 'exception');
    backend.refusedLater = [{ barcode: code(7), why: 'maker' }];
    expect(await runner(backend).go()).toMatchObject({
      brandRuleId: 'rule-1',
      active: true,
      covered: 116,
      not: [
        { barcode: code(3), why: 'Its list changed since you looked.' },
        { barcode: code(60), why: 'It has a rule for this already.' },
        { barcode: code(61), why: 'It’s an exception.' },
        { barcode: code(7), why: 'Its maker isn’t one you ticked.' },
      ],
    });
  });

  it('carries on from any answer that was lost, storing nothing twice', async () => {
    for (const when of ['before', 'after'] as const) {
      for (let call = 1; call <= 7; call++) {
        const backend = new Backend();
        backend.fail = { call, when };
        const { go } = runner(backend);
        await expect(go(), `${when} ${call}`).rejects.toThrow('No answer.');
        if (!(call === 7 && when === 'after')) {
          expect(backend.active.size, `nothing counts yet: ${when} ${call}`).toBe(0);
        }
        backend.fail = null;
        expect(await go(), `${when} ${call}`).toMatchObject({ covered: 120, not: [] });
        expect(backend.written.size).toBe(1);
        expect(backend.active.size).toBe(120);
      }
    }
  });

  it('asks again what a lost last answer did, rather than storing them again', async () => {
    const backend = new Backend();
    backend.fail = { call: 7, when: 'after' };
    const { go } = runner(backend);
    await expect(go()).rejects.toThrow();
    backend.fail = null;
    backend.calls = [];
    await go();
    expect(backend.calls).toEqual(['activate']);
  });

  it('asks again whatever the page shows by then: products that count can’t be ticked', async () => {
    const backend = new Backend();
    backend.fail = { call: 7, when: 'after' };
    const { go } = runner(backend);
    await expect(go()).rejects.toThrow();
    backend.fail = null;
    backend.calls = [];
    expect(await go({ chosen: [], leftOut: [] })).toMatchObject({ covered: 120, not: [] });
    expect(backend.calls).toEqual(['activate']);
  });

  it('is done once the last request is answered, even if every product was refused then', async () => {
    const backend = new Backend();
    backend.refusedLater = choose(2).map((c) => ({ barcode: c.barcode, why: 'changed' }));
    const { go, state } = runner(backend);
    const sentWith = state.activateId;
    // The brand rule is in use, so the page says so rather than offering to carry on.
    expect(await go({ chosen: choose(2), leftOut: [] })).toEqual({
      brandRuleId: 'rule-1',
      active: true,
      covered: 0,
      not: choose(2).map((c) => ({
        barcode: c.barcode,
        why: 'Its list changed since you looked.',
      })),
      putAway: 0,
      stillWaiting: 0,
    });
    // Nothing is left to ask about, and that request wouldn't be sent again with other products.
    expect(state.activating).toBeNull();
    expect(state.activateId).not.toBe(sentWith);
    backend.refusedLater = [];
    backend.calls = [];
    expect(await go({ chosen: choose(2), leftOut: [] })).toMatchObject({ covered: 2, not: [] });
    expect(backend.calls).toEqual(['store 2+0', 'drafts', 'activate']);
  });

  it('stores them again after a refusal, with what’s on screen now', async () => {
    const backend = new Backend();
    backend.fail = {
      call: 7,
      when: 'before',
      error: Object.assign(new Error('Published again.'), { refused: true }),
    };
    const { go } = runner(backend);
    await expect(go()).rejects.toThrow('Published again.');
    backend.fail = null;
    backend.calls = [];
    const now = choose(120).map((c) => ({ ...c, key: c.key.replace(/^0/, 'a') }));
    expect(await go({ chosen: now })).toMatchObject({ covered: 120 });
    expect(backend.calls[0]).toBe('store 0+2');
    expect(backend.active.get(code(5))).toBe(now[5]!.key);
  });

  it('drops a draft the owner no longer confirms before any count', async () => {
    const backend = new Backend();
    backend.fail = { call: 4, when: 'after' };
    const { go } = runner(backend);
    await expect(go()).rejects.toThrow();
    backend.fail = null;
    // Not ticked any more, and not one it could cover either, so nothing else mentions it.
    expect(await go({ chosen: choose(120).slice(1) })).toMatchObject({ covered: 119 });
    expect(backend.calls).toContain(`drop ${code(0)}`);
    expect(backend.active.has(code(0))).toBe(false);
  });

  it('is another brand rule once what it says has changed after a lost answer', async () => {
    const backend = new Backend();
    backend.fail = { call: 1, when: 'after' };
    const { go } = runner(backend);
    await expect(go()).rejects.toThrow();
    backend.fail = null;
    const evidence = { ...APPROVAL.stated.evidence, note: 'Reworded.' };
    expect(await go({ stated: { ...APPROVAL.stated, evidence } })).toMatchObject({
      brandRuleId: 'rule-2',
    });
  });

  it('makes nothing count once the page has gone', async () => {
    const backend = new Backend();
    const { go, stop } = runner(backend);
    const store = backend.store;
    backend.store = (sent) => {
      if (backend.calls.length === 3) stop();
      return store(sent);
    };
    await expect(go()).rejects.toThrow(Stopped);
    expect(backend.calls).toEqual(['write', 'store 0+2', 'store 50+0', 'store 50+0']);
    expect(backend.active.size).toBe(0);
  });

  it('makes nothing count when no product could be stored', async () => {
    const backend = new Backend();
    for (const c of choose(2)) backend.outcomes.set(c.barcode, 'changed');
    expect(await runner(backend).go({ chosen: choose(2), leftOut: [] })).toMatchObject({
      active: false,
      covered: 0,
      not: [{ barcode: code(0) }, { barcode: code(1) }],
    });
    expect(backend.calls).not.toContain('activate');
  });
});

describe('covering more products with a brand rule in use', () => {
  const MORE: Approval = {
    ...APPROVAL,
    exceptions: [],
    chosen: choose(3),
    leftOut: [],
    putAway: [{ barcode: code(900), fingerprint: 'v2:a' }],
  };

  it('stores them, makes them count, and puts away those that aren’t ticked', async () => {
    const backend = new Backend();
    const { go } = runner(backend, MORE, 'rule-9');
    expect(await go()).toEqual({
      brandRuleId: 'rule-9',
      active: true,
      covered: 3,
      not: [],
      putAway: 1,
      stillWaiting: 0,
    });
    expect(backend.calls).toEqual(['store 3+0', 'drafts', 'activate', 'put away 1']);
    expect(backend.away).toEqual([code(900)]);
  });

  it('puts none away until the others count', async () => {
    for (const call of [1, 2, 3]) {
      const backend = new Backend();
      backend.fail = { call, when: 'before' };
      await expect(runner(backend, MORE, 'rule-9').go()).rejects.toThrow('No answer.');
      expect(backend.away).toEqual([]);
    }
    const none = new Backend();
    for (const c of MORE.chosen) none.outcomes.set(c.barcode, 'changed');
    expect(await runner(none, MORE, 'rule-9').go()).toMatchObject({ active: false });
    expect(none.away).toEqual([]);
  });

  it('puts away what was confirmed then, once a lost answer is found', async () => {
    const backend = new Backend();
    backend.fail = { call: 3, when: 'after' };
    const { go } = runner(backend, MORE, 'rule-9');
    await expect(go()).rejects.toThrow('No answer.');
    backend.fail = null;
    // Whatever the page shows by then.
    expect(await go({ chosen: [], putAway: [] })).toMatchObject({ covered: 3 });
    expect(backend.away).toEqual([code(900)]);
  });

  it('asks again when the answer about putting them away is lost', async () => {
    const backend = new Backend();
    backend.fail = { call: 4, when: 'after' };
    expect(await runner(backend, MORE, 'rule-9').go()).toMatchObject({
      covered: 3,
      putAway: 1,
      stillWaiting: 0,
    });
    expect(backend.calls.slice(3)).toEqual(['put away 1', 'put away 1']);
  });

  it('still covers them when the others can’t be put away, and says so', async () => {
    const backend = new Backend();
    backend.putAway = async () => {
      throw new Error('No answer.');
    };
    expect(await runner(backend, MORE, 'rule-9').go()).toMatchObject({
      covered: 3,
      putAway: 0,
      stillWaiting: 1,
    });
  });

  it('doesn’t count one whose list changed as put away', async () => {
    const backend = new Backend();
    backend.changedSince = [code(900)];
    const putAway = [...MORE.putAway!, { barcode: code(901), fingerprint: 'v2:b' }];
    expect(await runner(backend, { ...MORE, putAway }, 'rule-9').go()).toMatchObject({
      covered: 3,
      putAway: 1,
      stillWaiting: 1,
    });
  });

  it('is for a brand rule in use: those not ticked aren’t exceptions', () => {
    const judged = (n: number) =>
      ({ barcode: code(n), facts: product(code(n), 'Cheese') }) as unknown as Judged;
    const approved = (inUse: boolean) =>
      approvalOf({
        stated: APPROVAL.stated,
        exceptions: APPROVAL.exceptions,
        chosen: [judged(1)],
        notTicked: [judged(2)],
        inUse,
        opened: true,
        note: '  ',
      });
    expect(approved(true)).toMatchObject({
      exceptions: [],
      leftOut: [],
      putAway: [{ barcode: code(2), fingerprint: labelFingerprint(CHEESE) }],
      note: null,
    });
    expect(approved(false)).toMatchObject({
      exceptions: APPROVAL.exceptions,
      leftOut: [code(2)],
      putAway: [],
    });
  });
});

describe('checking changed products again', () => {
  const these: ToCheck[] = [1, 2, 3].map((n) => ({
    ruleId: `rule-${n}`,
    title: `Cheese ${n}`,
    statement: `Says ${n}.`,
    needsOpened: n === 2,
    key: key(n),
  }));
  /** The function: `answers` says what happens to each rule, once. */
  const checking = (answers: Record<string, () => void> = {}) => {
    const sent: Record<string, unknown>[] = [];
    const ids = new Map<string, string>();
    const said: Progress[] = [];
    let next = 0;
    let stopped = false;
    return {
      sent,
      said,
      stop: () => (stopped = true),
      go: () =>
        checkAgain(
          these,
          ids,
          async (one) => {
            sent.push(one);
            const answer = answers[one.rule_id];
            delete answers[one.rule_id];
            answer?.();
          },
          {
            id: () => `id-${next++}`,
            progress: (p) => said.push(p),
            stopped: () => stopped,
          },
        ),
    };
  };
  const refuse = () => {
    throw Object.assign(new Error('Look again.'), { refused: true });
  };
  const lose = () => {
    throw new Error('No answer.');
  };

  it('sends each with what was on screen, one at a time', async () => {
    const { go, sent, said } = checking();
    expect(await go()).toEqual({ checked: 3, not: [], stopped: null });
    expect(sent.map((s) => [s.rule_id, s.request_id, s.confirmed, s.opened, s.key])).toEqual([
      ['rule-1', 'id-0', ['Says 1.'], false, key(1)],
      ['rule-2', 'id-1', ['Says 2.'], true, key(2)],
      ['rule-3', 'id-2', ['Says 3.'], false, key(3)],
    ]);
    expect(said.map((p) => p.sent)).toEqual([0, 1, 2]);
  });

  it('goes on past one that’s refused', async () => {
    expect(await checking({ 'rule-2': refuse }).go()).toEqual({
      checked: 2,
      not: [{ title: 'Cheese 2', why: 'Look again.' }],
      stopped: null,
    });
  });

  it('stops without an answer, and asks with the same id the next time', async () => {
    const { go, sent } = checking({ 'rule-2': lose });
    expect(await go()).toEqual({
      checked: 1,
      not: [],
      stopped: { title: 'Cheese 2', why: 'No answer.' },
    });
    expect(sent).toHaveLength(2);
    await go();
    expect(sent.filter((s) => s.rule_id === 'rule-2').map((s) => s.request_id)).toEqual([
      'id-1',
      'id-1',
    ]);
  });

  it('sends nothing more once the page has gone', async () => {
    const { go, stop, sent } = checking({ 'rule-1': () => stop() });
    await expect(go()).rejects.toThrow(Stopped);
    expect(sent).toHaveLength(1);
  });
});

describe('why a product isn’t covered', () => {
  it('is always said in words', () => {
    const all = ['changed', 'not_found', 'member', 'has_rule', 'no_list', 'not_at_spot', 'refused'];
    const taken = ['not_taken_in', 'market', 'store_barcode', 'brand', 'maker', 'exception', 'new'];
    for (const why of [...all, ...taken]) expect(whyNot(why)).toMatch(/^[A-Z].+\.$/);
  });
});
