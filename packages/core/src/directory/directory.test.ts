import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Container } from '../container.js';
import { seedIds } from '../db/seed-ids.js';
import { createDefaultProfile } from '../profiles/profiles.js';
import { TeamService } from '../teams/teams.js';
import { competition, drawAndGenerate, TABLE_RULES } from '../test/esp04-fixture.js';
import { testContainer, rid } from '../test/harness.js';
import { DirectoryService } from './directory.js';

let ct: Container & { drop(): Promise<void> };
let dir: DirectoryService;
let fx: Awaited<ReturnType<typeof competition>>;

beforeAll(async () => {
  ct = await testContainer({ seed: true });
  dir = new DirectoryService(ct);
  fx = await competition(ct, { clauses: TABLE_RULES(), stages: [{ name: 'RR', format: 'round_robin' }], n: 4 });
  await drawAndGenerate(ct, fx.stageIds[0]!);
  for (const [i, p] of fx.principals.entries()) await ct.c.profiles.insertOne(createDefaultProfile(p, `dir_player_${i}`));
});
afterAll(() => ct.drop());

describe('directory names', () => {
  it('names public things and leaves unknown ids out', async () => {
    const [p1, p2] = fx.principals as [string, string];
    const rows = await dir.names(p1, [p2, seedIds.orgA, fx.eventId, 'usr_nobody', 'game_seed_synthetic', 'nonsense']);
    expect(rows.find((r) => r.id === p2)).toEqual({ id: p2, label: 'dir_player_1', href: '/players/dir_player_1' });
    expect(rows.map((r) => r.id).sort()).toEqual([p2, seedIds.orgA, fx.eventId, 'game_seed_synthetic'].sort());
  });

  it('hides a person from someone they blocked, and a private event from outsiders but not from its staff', async () => {
    const [p1, p2] = fx.principals as [string, string];
    await ct.c.blocks.insertOne({ _id: 'blk_dir', blockerId: p2, blockedId: p1, createdAt: new Date().toISOString() });
    expect(await dir.names(p1, [p2])).toEqual([]);
    expect(await dir.names(p2, [p1])).toEqual([]);
    await ct.c.blocks.deleteOne({ _id: 'blk_dir' });
    await ct.c.events.updateOne({ _id: fx.eventId }, { $set: { visibility: 'private' } });
    expect(await dir.names(p1, [fx.eventId])).toEqual([]);
    expect(await dir.names(seedIds.organizer, [fx.eventId])).toHaveLength(1);
    await ct.c.events.updateOne({ _id: fx.eventId }, { $set: { visibility: 'public' } });
  });

  it('shows the sides of a match only to its players and the event staff', async () => {
    const m = (await ct.c.matches.findOne({ eventId: fx.eventId, 'sides.1': { $exists: true } }))!;
    const player = fx.principals.find((p) => m.principalIds?.includes(p))!;
    const other = fx.principals.find((p) => !m.principalIds?.includes(p))!;
    expect((await dir.names(player, [m._id]))[0]?.label).toBe(m.sides.map((s) => s.displayName).join(' – '));
    expect(await dir.names(seedIds.referee, [m._id])).toHaveLength(1);
    expect(await dir.names(other, [m._id])).toEqual([]);
  });
});

describe('scopes', () => {
  it('lists the organization and its events for an organizer, only the event for a referee, nothing for a player', async () => {
    const org = await dir.scopes(seedIds.organizer, 'event.manage');
    expect(org.some((s) => s.type === 'organization' && s.id === seedIds.orgA && s.roles.includes('organizer'))).toBe(true);
    expect((await dir.scopes(seedIds.organizer)).some((s) => s.id === fx.eventId && s.state)).toBe(true);
    const ref = await dir.scopes(seedIds.referee);
    expect(ref.find((s) => s.id === fx.eventId)?.roles).toEqual(['referee']);
    expect(ref.some((s) => s.type === 'organization')).toBe(false);
    expect(await dir.scopes(seedIds.referee, 'event.manage')).toEqual([]);
    expect(await dir.scopes(fx.principals[0]!)).toEqual([]);
  });
});

it('team activity is for members and shows the open matches of the team', async () => {
  const svc = new TeamService(ct);
  const [owner, outsider] = fx.principals as [string, string];
  const team = await svc.createTeam(owner, { name: 'تیم فهرست', tag: 'DIR', gameId: 'game_seed_synthetic', organizationId: null, description: null, city: null, links: [], sponsors: [], logoFileId: null, coverFileId: null }, rid());
  await ct.c.participations.updateOne({ _id: fx.participants[0]! }, { $set: { 'snapshot.teamId': team._id } });
  const a = await svc.activity(owner, team._id, rid());
  expect(a.registrations).toEqual([]);
  expect(a.matches).toHaveLength(3); // round robin of four
  expect(a.matches.every((m) => m.sides.length === 2 && m.eventName)).toBe(true);
  await expect(svc.activity(outsider, team._id, rid())).rejects.toMatchObject({ code: 'FORBIDDEN' });
});
