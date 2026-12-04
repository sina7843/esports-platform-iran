import { describe, expect, it } from 'vitest';
import {
  advanceFromGroups, applyChallenge, bracketDraw, doubleElimination, drawGroups, eliminationStandings, EngineError, formatDecimal, generatePhase, generatePlan,
  lobbyRound, lobbyStandings, nextPow2, parseDecimal, recordStandings, resolveBracket, rngFrom, ruleAtUse, seedOrder, seedOrderFor, shuffle, singleElimination, snake,
  swissPair, tableStandings, timeTrialStandings, validateChallenge, validatePlacements, validateRules, type PlayedMatch, type StandingRow,
} from './index.js';

/** Coverage gaps for the pure competition engine: precision, error paths, rule-at-use referrals, seeding/draw edges. */
const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i + 1}`);
const engineCode = (fn: () => unknown) => {
  try {
    fn();
    return 'OK';
  } catch (e) {
    return e instanceof EngineError ? e.code : `ERR:${(e as Error).message}`;
  }
};
const TABLE = { 'points.win': 3, 'points.draw': 1, 'points.loss': 0, 'tiebreak.order': ['score_diff'] };

describe('exact decimals and reproducible randomness (FMT-003, DRAW-003)', () => {
  it('parses at the declared precision without rounding and formats back exactly', () => {
    expect(parseDecimal('12.340', 3)).toBe(12340);
    expect(parseDecimal('12.3', 3)).toBe(12300);
    expect(parseDecimal(' 7 ', 2)).toBe(700);
    expect(parseDecimal('-0.5', 1)).toBe(-5);
    expect(parseDecimal(42, 0)).toBe(42);
    for (const bad of ['1.2345', 'abc', '1e3', '1.', '+1', '', '1,5']) expect(() => parseDecimal(bad, 3)).toThrow();
    expect(() => parseDecimal('9007199254740993', 0)).toThrow(/range/);
    expect(formatDecimal(5, 3)).toBe('0.005');
    expect(formatDecimal(-5, 3)).toBe('-0.005');
    expect(formatDecimal(12340, 3)).toBe('12.340');
    expect(formatDecimal(17, 0)).toBe('17');
    for (const s of ['0.001', '-12.500', '999999.999']) expect(formatDecimal(parseDecimal(s, 3), 3)).toBe(s);
  });

  it('the generator is deterministic per seed, stays in [0,1) and shuffle returns a new permutation', () => {
    const a = rngFrom('seed-x');
    const b = rngFrom('seed-x');
    const xs = Array.from({ length: 1000 }, () => a());
    expect(Array.from({ length: 1000 }, () => b())).toEqual(xs);
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    const src = ids(20);
    const copy = [...src];
    const out = shuffle(src, rngFrom('s'));
    expect(src).toEqual(copy); // input untouched
    expect([...out].sort()).toEqual([...src].sort());
    expect(shuffle(src, rngFrom('s'))).toEqual(out);
  });
});

describe('bracket structure and resolution (FMT-001/002)', () => {
  it('standard seed order keeps the top two seeds apart until the final', () => {
    expect(seedOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
    expect(seedOrder(2)).toEqual([1, 2]);
    expect([nextPow2(0), nextPow2(1), nextPow2(2), nextPow2(5), nextPow2(16), nextPow2(17)]).toEqual([1, 1, 2, 8, 16, 32]);
    const order = seedOrder(16);
    expect(order.indexOf(1) < 8).toBe(true);
    expect(order.indexOf(2) >= 8).toBe(true);
  });

  it('refuses fields below two and adds no third-place match to a two-player bracket', () => {
    expect(engineCode(() => singleElimination(1, { thirdPlace: true }))).toBe('INPUT_INVALID');
    expect(engineCode(() => doubleElimination(0, { grandFinal: 'single' }))).toBe('INPUT_INVALID');
    const two = singleElimination(2, { thirdPlace: true });
    expect(two.slots.map((s) => s.key)).toEqual(['W1-1']);
    expect(two.meta['thirdPlace']).toBe(false);
  });

  it('a duplicated seed that would make someone play itself is refused, never silently resolved', () => {
    const plan = singleElimination(2, { thirdPlace: false });
    expect(engineCode(() => resolveBracket(plan, ['p1', 'p1'], {}))).toBe('INPUT_INVALID');
  });

  it('single elimination with third place ranks 1..4 distinctly', () => {
    const plan = singleElimination(4, { thirdPlace: true });
    const seeds = ids(4);
    const res = { 'W1-1': { kind: 'win' as const, winner: 0 }, 'W1-2': { kind: 'win' as const, winner: 1 }, 'W2-1': { kind: 'win' as const, winner: 1 }, P3: { kind: 'win' as const, winner: 0 } };
    const st = resolveBracket(plan, seeds, res);
    expect(st['W2-1']!.participants).toEqual(['p1', 'p3']);
    const rows = eliminationStandings(plan, st);
    expect(rows.map((r) => [r.id, r.rank])).toEqual([['p3', 1], ['p1', 2], ['p4', 3], ['p2', 4]]);
  });

  it('no champion is declared while the final is unplayed', () => {
    const plan = singleElimination(4, { thirdPlace: false });
    const st = resolveBracket(plan, ids(4), { 'W1-1': { kind: 'win', winner: 0 }, 'W1-2': { kind: 'win', winner: 0 } });
    expect(st['W2-1']!.status).toBe('ready');
    expect(eliminationStandings(plan, st).some((r) => r.rank === 1 && r.metrics['depth'] === 1_000_000)).toBe(false);
  });

  it('double elimination: the reset final waits for GF, is not needed when the WB champion wins GF and is played otherwise', () => {
    const plan = doubleElimination(2, { grandFinal: 'reset' });
    const seeds = ['a', 'b'];
    expect(resolveBracket(plan, seeds, { 'W1-1': { kind: 'win', winner: 0 } })['GF2']!.status).toBe('waiting');
    const wbWins = resolveBracket(plan, seeds, { 'W1-1': { kind: 'win', winner: 0 }, GF: { kind: 'win', winner: 0 } });
    expect(wbWins['GF2']).toMatchObject({ status: 'not_needed', winner: 'a' });
    expect(eliminationStandings(plan, wbWins)[0]).toMatchObject({ id: 'a', rank: 1 });
    const lbWins = resolveBracket(plan, seeds, { 'W1-1': { kind: 'win', winner: 0 }, GF: { kind: 'win', winner: 1 } });
    expect(lbWins['GF2']!.status).toBe('ready');
    expect(eliminationStandings(plan, lbWins).some((r) => r.rank === 1 && r.metrics['depth'] === 1_000_000)).toBe(false);
    const reset = resolveBracket(plan, seeds, { 'W1-1': { kind: 'win', winner: 0 }, GF: { kind: 'win', winner: 1 }, GF2: { kind: 'win', winner: 1 } });
    expect(eliminationStandings(plan, reset).map((r) => [r.id, r.rank])).toEqual([['b', 1], ['a', 2]]);
  });
});

describe('table standings: rules used at the moment of need (FMT-003/004)', () => {
  const m = (a: string, b: string | 'BYE', result: PlayedMatch['result']): PlayedMatch => ({ a, b, result });

  it('a forfeit uses the forfeit score and forfeit points; without those rules an official decides', () => {
    const forfeit = m('a', 'b', { kind: 'win', winner: 1, forfeit: true });
    expect(engineCode(() => tableStandings(['a', 'b'], [forfeit], TABLE))).toBe('NEEDS_REVIEW');
    const rows = tableStandings(['a', 'b'], [forfeit], { ...TABLE, 'forfeit.score': [3, 0], 'points.forfeit_win': 3, 'points.forfeit_loss': -1 });
    const b = rows.find((r) => r.id === 'b')!;
    const a = rows.find((r) => r.id === 'a')!;
    expect(b).toMatchObject({ rank: 1, metrics: expect.objectContaining({ points: 3, score_for: 3, score_against: 0, wins: 1 }) });
    expect(a.metrics).toMatchObject({ points: -1, score_for: 0, score_against: 3, losses: 1 });
  });

  it('double no-show: both_loss scores the forfeit loss, any other policy is referred, missing policy is referred', () => {
    const dns = m('a', 'b', { kind: 'double_forfeit' });
    expect(engineCode(() => tableStandings(['a', 'b'], [dns], TABLE))).toBe('NEEDS_REVIEW');
    expect(engineCode(() => tableStandings(['a', 'b'], [dns], { ...TABLE, 'noshow.double': 'replay', 'points.forfeit_loss': 0 }))).toBe('NEEDS_REVIEW');
    const rows = tableStandings(['a', 'b'], [dns], { ...TABLE, 'noshow.double': 'both_loss', 'points.forfeit_loss': -2 });
    expect(rows.every((r) => r.metrics['points'] === -2 && r.metrics['losses'] === 1)).toBe(true);
    expect(rows.every((r) => r.unresolvedTie)).toBe(true); // nothing separates them: flagged, not invented
  });

  it('a bye needs swiss.bye_points; withdrawal "void" removes the withdrawn side matches and lists it last', () => {
    expect(engineCode(() => tableStandings(['a'], [m('a', 'BYE', { kind: 'win', winner: 0 })], TABLE))).toBe('NEEDS_REVIEW');
    expect(tableStandings(['a'], [m('a', 'BYE', { kind: 'win', winner: 0 })], { ...TABLE, 'swiss.bye_points': 3 })[0]!.metrics['points']).toBe(3);
    const ms = [m('a', 'w', { kind: 'win', winner: 1, scores: [0, 2] }), m('a', 'b', { kind: 'win', winner: 0, scores: [1, 0] }), m('b', 'w', { kind: 'win', winner: 0, scores: [3, 0] })];
    expect(engineCode(() => tableStandings(['a', 'b', 'w'], ms, TABLE, { withdrawn: ['w'] }))).toBe('NEEDS_REVIEW');
    const voided = tableStandings(['a', 'b', 'w'], ms, { ...TABLE, 'withdrawal.previous_results': 'void' }, { withdrawn: ['w'] });
    expect(voided.map((r) => r.id)).toEqual(['a', 'b', 'w']);
    expect(voided[0]!.metrics['points']).toBe(3);
    expect(voided[1]!.metrics['points']).toBe(0); // the win over the withdrawn side no longer counts
    expect(voided[2]!.metrics['withdrawn']).toBe(1);
    const kept = tableStandings(['a', 'b', 'w'], ms, { ...TABLE, 'withdrawal.previous_results': 'keep' }, { withdrawn: ['w'] });
    expect(kept.find((r) => r.id === 'b')!.metrics['points']).toBe(3);
  });

  it('point penalties apply before ranking; unknown participants and self-play are refused', () => {
    const ms = [m('a', 'b', { kind: 'win', winner: 0, scores: [2, 1] })];
    const rows = tableStandings(['a', 'b'], ms, TABLE, { penalties: { a: 4 } });
    expect(rows.map((r) => r.id)).toEqual(['b', 'a']);
    expect(rows[1]!.metrics).toMatchObject({ points: -1, penalty: 4 });
    expect(engineCode(() => tableStandings(['a'], [m('a', 'zz', { kind: 'draw' })], TABLE))).toBe('INPUT_INVALID');
    expect(engineCode(() => tableStandings(['a'], [m('a', 'a', { kind: 'draw' })], TABLE))).toBe('INPUT_INVALID');
    expect(engineCode(() => tableStandings(['a', 'b'], [m('a', 'b', { kind: 'placements', placements: [] })], TABLE))).toBe('INPUT_INVALID');
  });
});

describe('Swiss pairing edges (FMT-005)', () => {
  it('the bye goes to the lowest-ranked participant without a bye; a second bye is explained', () => {
    const base = { ids: ids(5), points: { p1: 2, p2: 2, p3: 1, p4: 1, p5: 0 }, played: [] as Array<[string, string]>, method: 'monrad' as const };
    expect(swissPair({ ...base, byes: [] }).bye).toBe('p5');
    expect(swissPair({ ...base, byes: ['p5'] }).bye).toBe('p4');
    const all = swissPair({ ...base, byes: ids(5) });
    expect(all.bye).toBe('p5');
    expect(all.explanations.join(' ')).toMatch(/second one/);
  });

  it('avoids rematches when a complete alternative exists, and explains one when it is unavoidable', () => {
    const r = swissPair({ ids: ids(4), points: {}, played: [['p1', 'p2']], byes: [], method: 'monrad' });
    const keys = r.pairs.map(([a, b]) => [a, b].sort().join('|'));
    expect(keys).not.toContain('p1|p2');
    expect(r.explanations).toEqual([]);
    const forced = swissPair({ ids: ['a', 'b'], points: {}, played: [['a', 'b']], byes: [], method: 'dutch' });
    expect(forced.pairs).toEqual([['a', 'b']]);
    expect(forced.explanations[0]).toMatch(/unavoidable/);
  });

  it('every participant appears exactly once per round (pairs + bye)', () => {
    const field = ids(11);
    const points = Object.fromEntries(field.map((id, i) => [id, i % 3]));
    const r = swissPair({ ids: field, points, played: [], byes: [], method: 'dutch' });
    const seen = [...r.pairs.flat(), r.bye!];
    expect(seen.sort()).toEqual([...field].sort());
  });
});

describe('lobbies, records and time trials (FMT-001, AC-06)', () => {
  it('snake distribution balances seeds and lobby sizes never exceed lobby.size', () => {
    expect(snake(ids(6), 3)).toEqual([['p1', 'p6'], ['p2', 'p5'], ['p3', 'p4']]);
    for (const n of [2, 9, 10, 17, 33]) {
      const slots = lobbyRound(ids(n), 1, 8);
      expect(slots.every((s) => s.sources.length <= 8)).toBe(true);
      expect(slots.flatMap((s) => s.sources).length).toBe(n);
    }
    expect(engineCode(() => lobbyRound(['solo'], 1, 8))).toBe('INPUT_INVALID');
  });

  it('placement validation names every problem', () => {
    const errs = validatePlacements(['a', 'b', 'c'], [{ id: 'a', placement: 1, kills: 0 }, { id: 'a', placement: 3, kills: -1 }, { id: 'x', placement: 3, kills: 0 }]);
    expect(errs.join(' | ')).toMatch(/appears twice/);
    expect(errs.join(' | ')).toMatch(/missing placements for b, c/);
    expect(errs.join(' | ')).toMatch(/not in this lobby: x/);
    expect(errs.join(' | ')).toMatch(/without gaps or duplicates/);
    expect(errs.join(' | ')).toMatch(/kills/);
  });

  it('lobby penalties and the last_round_placement tie-break come from the rules', () => {
    const rules = { 'lobby.placement_points': [10, 5], 'lobby.kill_points': 1, 'lobby.tiebreak': ['last_round_placement'] };
    const results = [
      { round: 1, lobby: 'L1', members: ['a', 'b'], placements: [{ id: 'a', placement: 1, kills: 0 }, { id: 'b', placement: 2, kills: 5 }] },
      { round: 2, lobby: 'L1', members: ['a', 'b'], placements: [{ id: 'a', placement: 2, kills: 0 }, { id: 'b', placement: 1, kills: 0 }] },
    ];
    // a: 10+5 = 15; b: 5+5+10 = 20
    const rows = lobbyStandings(['a', 'b'], results, rules);
    expect(rows.map((r) => [r.id, r.metrics['total_points']])).toEqual([['b', 20], ['a', 15]]);
    const pen = lobbyStandings(['a', 'b'], results, rules, {}, { b: 5 }); // tied at 15, b placed 1st in the last round
    expect(pen.map((r) => [r.id, r.rank, r.unresolvedTie])).toEqual([['b', 1, false], ['a', 2, false]]);
    expect(engineCode(() => lobbyStandings(['a'], [{ round: 1, lobby: 'L', members: ['a', 'z'], placements: [{ id: 'a', placement: 1, kills: 0 }, { id: 'z', placement: 2, kills: 0 }] }], rules))).toBe('INPUT_INVALID');
  });

  it('record "lower is better" with earliest tie-break; over-limit attempts and bad instants are refused', () => {
    const rules = { 'record.better': 'lower', 'record.precision': 2, 'record.max_attempts': 2, 'record.tiebreak': 'earliest' };
    const rows = recordStandings(['a', 'b', 'c'], [
      { id: 'a', attempt: 1, value: '9.50', at: '2026-01-01T10:05:00Z' },
      { id: 'b', attempt: 1, value: '9.5', at: '2026-01-01T10:00:00Z' },
      { id: 'b', attempt: 2, value: '11.00', at: '2026-01-01T10:10:00Z' },
    ], rules);
    expect(rows.map((r) => [r.id, r.rank])).toEqual([['b', 1], ['a', 2], ['c', 3]]);
    expect(rows[0]!.metrics['best']).toBe(950);
    expect(engineCode(() => recordStandings(['a'], [{ id: 'a', attempt: 3, value: '1', at: '2026-01-01T00:00:00Z' }], rules))).toBe('INPUT_INVALID');
    expect(engineCode(() => recordStandings(['a'], [{ id: 'a', attempt: 1, value: '1', at: 'yesterday' }], rules))).toBe('INPUT_INVALID');
    expect(engineCode(() => recordStandings(['a'], [{ id: 'q', attempt: 1, value: '1', at: '2026-01-01T00:00:00Z' }], rules))).toBe('INPUT_INVALID');
    expect(() => recordStandings(['a'], [{ id: 'a', attempt: 1, value: '1.234', at: '2026-01-01T00:00:00Z' }], rules)).toThrow(/decimal places/);
  });

  it('time trial adds penalties, ranks DNF last without flagging them, and refuses inconsistent attempts', () => {
    const rules = { 'time.max_attempts': 2, 'time.tiebreak': 'shared' };
    const rows = timeTrialStandings(['a', 'b', 'c', 'd'], [
      { id: 'a', attempt: 1, timeMs: 60_000, penaltyMs: 5_000, dnf: false },
      { id: 'b', attempt: 1, timeMs: 62_000, penaltyMs: 0, dnf: false },
      { id: 'c', attempt: 1, timeMs: null, penaltyMs: 0, dnf: true },
      { id: 'd', attempt: 1, timeMs: null, penaltyMs: 0, dnf: true },
    ], rules);
    expect(rows.map((r) => [r.id, r.rank])).toEqual([['b', 1], ['a', 2], ['c', 3], ['d', 3]]);
    expect(rows[1]!.metrics['best_ms']).toBe(65_000);
    expect(rows.slice(2).every((r) => r.metrics['dnf'] === 1 && !r.unresolvedTie)).toBe(true);
    const bad = (a: object) => engineCode(() => timeTrialStandings(['a'], [{ id: 'a', attempt: 1, timeMs: 1, penaltyMs: 0, dnf: false, ...a }], rules));
    expect(bad({ dnf: true })).toBe('INPUT_INVALID'); // DNF with a time
    expect(bad({ timeMs: null })).toBe('INPUT_INVALID');
    expect(bad({ timeMs: 1.5 })).toBe('INPUT_INVALID');
    expect(bad({ penaltyMs: -1 })).toBe('INPUT_INVALID');
    expect(bad({ attempt: 3 })).toBe('INPUT_INVALID');
  });
});

describe('ladder and rule validation (FMT-001/002)', () => {
  it('challenge validation covers self, downward, range and open challenges; insert shifts the in-between positions', () => {
    const L = ['a', 'b', 'c', 'd', 'e'];
    expect(engineCode(() => validateChallenge(L, 'c', 'c', 2, []))).toBe('INPUT_INVALID');
    expect(engineCode(() => validateChallenge(L, 'b', 'd', 2, []))).toBe('INPUT_INVALID');
    expect(engineCode(() => validateChallenge(L, 'e', 'b', 2, []))).toBe('INPUT_INVALID');
    expect(engineCode(() => validateChallenge(L, 'x', 'a', 2, []))).toBe('INPUT_INVALID');
    expect(engineCode(() => validateChallenge(L, 'd', 'b', 2, [['b', 'a']]))).toBe('INPUT_INVALID');
    expect(engineCode(() => validateChallenge(L, 'd', 'b', 2, [['e', 'c']]))).toBe('OK');
    expect(applyChallenge(L, 'd', 'b', true, 'insert')).toEqual(['a', 'd', 'b', 'c', 'e']);
    expect(applyChallenge(L, 'd', 'b', true, 'swap')).toEqual(['a', 'd', 'c', 'b', 'e']);
    expect(applyChallenge(L, 'd', 'b', false, 'swap')).toEqual(L);
  });

  it('typed rule validation reports wrong types and short lobby point tables; ruleAtUse refers missing keys', () => {
    const v = validateRules('multi_lobby', { 'lobby.size': 4, 'lobby.rounds': 0, 'lobby.placement_points': [3, 2], 'lobby.kill_points': 1.5, 'lobby.tiebreak': [], 'lobby.assignment': 'random' });
    expect(v.ok).toBe(false);
    expect(v.invalid.map((i) => i.key).sort()).toEqual(['lobby.assignment', 'lobby.kill_points', 'lobby.placement_points', 'lobby.rounds', 'lobby.tiebreak']);
    expect(validateRules('single_elim', { 'elim.third_place': 'yes' }).invalid[0]!.key).toBe('elim.third_place');
    expect(validateRules('swiss', {}).missing).toEqual(['swiss.rounds', 'swiss.pairing', 'points.win', 'points.draw', 'points.loss', 'tiebreak.order']);
    expect(validateRules('round_robin', { ...TABLE, 'rr.legs': 1, 'tiebreak.order': ['coin_flip'] }).invalid[0]!.key).toBe('tiebreak.order');
    expect(engineCode(() => ruleAtUse({}, 'forfeit.score', 'a forfeit'))).toBe('NEEDS_REVIEW');
    expect(ruleAtUse({ 'forfeit.score': [0, 0] }, 'forfeit.score', 'x')).toEqual([0, 0]);
  });

  it('generatePlan refuses mixed directly and groups without a draw; phases prefix every slot reference', () => {
    expect(engineCode(() => generatePlan('mixed', { order: ids(4) }, {}))).toBe('INPUT_INVALID');
    expect(engineCode(() => generatePlan('groups', { order: ids(4) }, { ...TABLE, 'groups.count': 2, 'groups.advance_per_group': 1, 'rr.legs': 1 }))).toBe('INPUT_INVALID');
    expect(engineCode(() => generatePlan('single_elim', { order: ids(4) }, {}))).toBe('RULE_MISSING');
    const p = generatePhase({ key: 'playoff', format: 'single_elim', advance: null }, 1, { order: ids(4) }, { 'elim.third_place': false });
    expect(p.slots.every((s) => s.key.startsWith('P2:'))).toBe(true);
    const refs = p.slots.flatMap((s) => s.sources).filter((s) => s.kind === 'winner');
    expect(refs.length).toBeGreaterThan(0);
    expect(refs.every((s) => s.kind === 'winner' && s.slot.startsWith('P2:'))).toBe(true);
  });
});

describe('seeding, group and bracket draws (DRAW-001/002)', () => {
  it('manual seeding needs 1..n exactly; duplicate entrants are refused; ranking ties are drawn and explained', () => {
    const rng = rngFrom('x');
    expect(engineCode(() => seedOrderFor([{ id: 'a', seed: 1 }, { id: 'b', seed: 3 }], 'manual', rng))).toBe('INPUT_INVALID');
    expect(engineCode(() => seedOrderFor([{ id: 'a', seed: 1 }, { id: 'b' }], 'manual', rng))).toBe('INPUT_INVALID');
    expect(engineCode(() => seedOrderFor([{ id: 'a' }, { id: 'a' }], 'random', rng))).toBe('INPUT_INVALID');
    expect(seedOrderFor([{ id: 'a', seed: 2 }, { id: 'b', seed: 1 }], 'manual', rng).order).toEqual(['b', 'a']);
    const r = seedOrderFor([{ id: 'a', rank: 5 }, { id: 'b', rank: 1 }, { id: 'c', rank: 5 }, { id: 'd' }], 'ranking', rngFrom('t'));
    expect(r.order[0]).toBe('b');
    expect(r.order[3]).toBe('d'); // missing rank goes last
    expect(r.explanations).toHaveLength(1);
    expect(r.explanations[0]).toMatch(/share rank=5/);
  });

  it('group draw: bad counts and overfull explicit pots are refused; group names continue past Z', () => {
    const es = ids(4).map((id) => ({ id }));
    expect(engineCode(() => drawGroups(es, ids(4), 0, 'none', rngFrom('g')))).toBe('INPUT_INVALID');
    expect(engineCode(() => drawGroups(es, ids(4), 5, 'none', rngFrom('g')))).toBe('INPUT_INVALID');
    const pots = ids(4).map((id) => ({ id, pot: 1 }));
    expect(engineCode(() => drawGroups(pots, ids(4), 2, 'none', rngFrom('g')))).toBe('INPUT_INVALID');
    const big = ids(28);
    const g = drawGroups(big.map((id) => ({ id })), big, 28, 'none', rngFrom('g')).groups;
    expect(Object.keys(g).slice(25)).toEqual(['Z', 'G27', 'G28']);
    expect(Object.values(g).every((m) => m.length === 1)).toBe(true);
  });

  it('bracket draw: seeded methods keep the seeding and explain a clash; random re-draws until separated', () => {
    const ent = [{ id: 'a', seed: 1, region: 'تهران' }, { id: 'b', seed: 2, region: 'شیراز' }, { id: 'c', seed: 3, region: 'شیراز' }, { id: 'd', seed: 4, region: 'تهران' }];
    // seeds 1v4 and 2v3 both clash by region
    const seeded = bracketDraw(ent, 'manual', 'region', 'seed-1');
    expect(seeded.order).toEqual(['a', 'b', 'c', 'd']);
    expect(seeded.explanations.join(' ')).toMatch(/takes precedence/);
    const random = bracketDraw(ent, 'random', 'region', 'seed-1');
    const pos = seedOrder(4);
    for (let i = 0; i < 4; i += 2) {
      const x = ent.find((e) => e.id === random.order[pos[i]! - 1])!;
      const y = ent.find((e) => e.id === random.order[pos[i + 1]! - 1])!;
      expect(x.region).not.toBe(y.region);
    }
    expect(bracketDraw(ent, 'random', 'region', 'seed-1')).toEqual(random); // reproducible
    const same = ent.map((e) => ({ ...e, region: 'تهران' }));
    expect(engineCode(() => bracketDraw(same, 'random', 'region', 's'))).toBe('CONSTRAINT_UNSATISFIABLE');
  });

  it('advancement: best remaining ordered by points then score diff; a complete tie for the last place is referred', () => {
    const row = (id: string, rank: number, points: number, diff = 0): StandingRow => ({ id, rank, unresolvedTie: false, metrics: { points, score_diff: diff, score_for: 0 } });
    const tables = { A: [row('a1', 1, 9), row('a2', 2, 4, 1)], B: [row('b1', 1, 7), row('b2', 2, 4, 3)], C: [row('c1', 1, 6), row('c2', 2, 3)] };
    expect(advanceFromGroups(tables, 1, 2)).toEqual(['a1', 'b1', 'c1', 'b2', 'a2']);
    const tied = { A: [row('a1', 1, 9), row('a2', 2, 4, 1)], B: [row('b1', 1, 7), row('b2', 2, 4, 1)] };
    expect(engineCode(() => advanceFromGroups(tied, 1, 1))).toBe('NEEDS_REVIEW');
    expect(advanceFromGroups(tied, 1, 2)).toEqual(['a1', 'b1', 'a2', 'b2']);
  });
});
