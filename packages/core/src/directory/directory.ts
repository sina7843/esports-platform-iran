import { rolePermissions, scopeInheritance, type Permission, type ScopeType } from '@esp/contracts';
import type { Container } from '../container.js';
import type { GrantDoc, MatchDoc } from '../db/collections.js';

export interface NameRow { id: string; label: string; href: string | null }
export interface ScopeRow { type: 'organization' | 'team' | 'event'; id: string; label: string; state: string | null; roles: string[] }

const HIDDEN_EVENT = ['draft', 'in_review'];
/** ponytail: a platform-wide role sees its 200 newest events and organizations; add a search box when that is not enough. */
const LIMIT = 200;
type StaffOf = (eventId: string) => Promise<boolean>;

export const matchLabel = (m: Pick<MatchDoc, '_id' | 'sides' | 'slot'>): string => m.sides.map((s) => s.displayName).join(' – ') || m.slot?.key || m._id;

/**
 * Names for internal ids, and the scopes a person works in, so that no page shows or asks for a raw id.
 * An id the viewer may not see is left out of the answer, exactly like an id that does not exist.
 */
export class DirectoryService {
  constructor(private readonly ct: Container) {}
  private get c() {
    return this.ct.c;
  }

  async names(viewer: string, ids: string[]): Promise<NameRow[]> {
    const of = (prefix: string) => ids.filter((id) => id.startsWith(`${prefix}_`));
    const seen = new Map<string, Promise<boolean>>();
    const staffOf: StaffOf = (eventId) => {
      if (!seen.has(eventId)) seen.set(eventId, this.ct.acl.can(viewer, 'event.read_private', { type: 'event', id: eventId }).catch(() => false));
      return seen.get(eventId)!;
    };
    const rows = await Promise.all([
      this.people(viewer, of('usr')), this.teams(of('team')), this.organizations(of('org')), this.games(of('game')),
      this.events(of('evt'), staffOf), this.matches(viewer, of('mch'), staffOf), this.registrations(viewer, of('reg'), staffOf),
    ]);
    return rows.flat();
  }

  /** Nicknames are public; a deleted account and a block in either direction stay hidden. */
  private async people(viewer: string, ids: string[]): Promise<NameRow[]> {
    if (!ids.length) return [];
    const [accounts, profiles, blocks] = await Promise.all([
      this.c.principals.find({ _id: { $in: ids }, deletedAt: null }, { projection: { status: 1 } }).toArray(),
      this.c.profiles.find({ _id: { $in: ids } }, { projection: { nickname: 1 } }).toArray(),
      this.c.blocks.find({ $or: [{ blockerId: viewer, blockedId: { $in: ids } }, { blockedId: viewer, blockerId: { $in: ids } }] }).toArray(),
    ]);
    const status = new Map(accounts.map((a) => [a._id, a.status]));
    const blocked = new Set(blocks.flatMap((b) => [b.blockerId, b.blockedId]).filter((id) => id !== viewer));
    return profiles
      .filter((p) => status.has(p._id) && !blocked.has(p._id))
      .map((p) => ({ id: p._id, label: p.nickname, href: status.get(p._id) === 'active' ? `/players/${encodeURIComponent(p.nickname)}` : null }));
  }

  private async teams(ids: string[]): Promise<NameRow[]> {
    if (!ids.length) return [];
    return (await this.c.teams.find({ _id: { $in: ids } }, { projection: { name: 1 } }).toArray()).map((t) => ({ id: t._id, label: t.name, href: `/teams/${t._id}` }));
  }

  private async organizations(ids: string[]): Promise<NameRow[]> {
    if (!ids.length) return [];
    const [orgs, verified] = await Promise.all([
      this.c.organizations.find({ _id: { $in: ids } }, { projection: { name: 1, slug: 1 } }).toArray(),
      this.c.organizerProfiles.find({ _id: { $in: ids }, 'verified.state': 'verified' }, { projection: { _id: 1 } }).toArray(),
    ]);
    const pages = new Set(verified.map((v) => v._id));
    return orgs.map((o) => ({ id: o._id, label: o.name, href: pages.has(o._id) ? `/organizers/${o.slug}` : null }));
  }

  private async games(ids: string[]): Promise<NameRow[]> {
    if (!ids.length) return [];
    return (await this.c.games.find({ _id: { $in: ids } }, { projection: { title: 1 } }).toArray()).map((g) => ({ id: g._id, label: g.title, href: `/games/${g._id}` }));
  }

  private async events(ids: string[], staffOf: StaffOf): Promise<NameRow[]> {
    if (!ids.length) return [];
    const rows = await this.c.events.find({ _id: { $in: ids } }, { projection: { name: 1, visibility: 1, state: 1 } }).toArray();
    const open = await Promise.all(rows.map(async (e) => (e.visibility === 'public' && !HIDDEN_EVENT.includes(e.state)) || (await staffOf(e._id))));
    return rows.filter((_, i) => open[i]).map((e) => ({ id: e._id, label: e.name, href: `/events/${e._id}` }));
  }

  /** Who meets in a later round is itself a result, so only the event's staff and the players of the match get the sides. */
  private async matches(viewer: string, ids: string[], staffOf: StaffOf): Promise<NameRow[]> {
    if (!ids.length) return [];
    const rows = await this.c.matches.find({ _id: { $in: ids } }).toArray();
    const open = await Promise.all(rows.map(async (m) => !!m.principalIds?.includes(viewer) || (await staffOf(m.eventId))));
    return rows.filter((_, i) => open[i]).map((m) => ({ id: m._id, label: matchLabel(m), href: `/matches/${m._id}` }));
  }

  private async registrations(viewer: string, ids: string[], staffOf: StaffOf): Promise<NameRow[]> {
    if (!ids.length) return [];
    const rows = await this.c.registrations.find({ _id: { $in: ids } }).toArray();
    const open = await Promise.all(rows.map(async (r) => r.applicantPrincipalId === viewer || r.roster.some((m) => m.principalId === viewer) || (await staffOf(r.eventId))));
    return rows.filter((_, i) => open[i]).map((r) => ({ id: r._id, label: r.displayName, href: null }));
  }

  /**
   * Organizations, teams and events the person holds a role in, with names. With `permission`, only the scopes where it
   * applies. An organization role also lists that organization's teams or events when the role reaches into them.
   */
  async scopes(viewer: string, permission?: Permission): Promise<ScopeRow[]> {
    const grants = (await this.ct.acl.activeGrants(viewer)).filter((g) => !permission || rolePermissions[g.role].includes(permission));
    const reaches = (g: GrantDoc, into: ScopeType) => scopeInheritance[g.role]?.includes(into) ?? false;
    const direct = (type: ScopeType) => grants.filter((g) => g.scope.type === type).map((g) => g.scope.id);
    const site = (into: ScopeType) => grants.some((g) => g.scope.type === 'site' && reaches(g, into));
    const orgsInto = (into: ScopeType) => grants.filter((g) => g.scope.type === 'organization' && reaches(g, into)).map((g) => g.scope.id);

    const [orgs, teams, events] = await Promise.all([
      this.c.organizations.find(site('organization') ? {} : { _id: { $in: direct('organization') } }, { projection: { name: 1 } }).sort({ createdAt: -1 }).limit(LIMIT).toArray(),
      this.c.teams
        .find(site('team') ? {} : { $or: [{ _id: { $in: direct('team') } }, { organizationId: { $in: orgsInto('team') } }] }, { projection: { name: 1, organizationId: 1 } })
        .sort({ createdAt: -1 }).limit(LIMIT).toArray(),
      this.c.events
        .find(site('event') ? {} : { $or: [{ _id: { $in: direct('event') } }, { organizerOrgId: { $in: orgsInto('event') } }] }, { projection: { name: 1, state: 1, organizerOrgId: 1 } })
        .sort({ createdAt: -1 }).limit(LIMIT).toArray(),
    ]);
    const roles = (type: ScopeType, id: string, parent?: string) => [
      ...new Set(
        grants
          .filter((g) => (g.scope.type === type && g.scope.id === id) || (reaches(g, type) && (g.scope.type === 'site' || (!!parent && g.scope.id === parent))))
          .map((g) => g.role),
      ),
    ];
    return [
      ...orgs.map((o) => ({ type: 'organization' as const, id: o._id, label: o.name, state: null, roles: roles('organization', o._id) })),
      ...teams.map((t) => ({ type: 'team' as const, id: t._id, label: t.name, state: null, roles: roles('team', t._id, t.organizationId ?? undefined) })),
      ...events.map((e) => ({ type: 'event' as const, id: e._id, label: e.name, state: e.state, roles: roles('event', e._id, e.organizerOrgId) })),
    ];
  }
}
