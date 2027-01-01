/** List pages per signed-in role; detail pages are found through their links. */
export const routes: Record<string, string[]> = {
  guest: ['/', '/events', '/rankings', '/rankings/formula', '/games', '/academy', '/news', '/recruitment', '/organizers', '/rules', '/search', '/verify', '/login', '/legal/terms', '/offline', '/403', '/no-such-page', '/stages/stg_seed_a', '/events/evt_seed_a/live',
    ...['events', 'teams', 'players', 'games', 'matches', 'stages', 'news', 'organizers', 'academy', 'rules'].map((p) => `/${p}/missing`)],
  player: ['/account', '/account/profile', '/account/security', '/account/notifications', '/account/registrations', '/account/courses', '/account/certificates', '/account/calendar', '/account/settings', '/account/privacy', '/messages', '/support', '/cases', '/teams', '/matches/mch_seed_a'],
  captain: ['/team', '/teams'],
  organizer: ['/organizer', '/organizer/access', '/teach', '/referee', '/newsroom', ...['', '/operations', '/results', '/broadcast', '/lan', '/ops'].map((p) => `/organizer/events/evt_seed_a${p}`)],
  referee: ['/referee', '/matches/mch_seed_a'],
  reporter: ['/newsroom'],
  finance: ['/finance', '/finance/approvals'],
  admin: ['/admin', '/admin/users', '/admin/reviews', '/admin/tickets', '/admin/tasks', '/admin/ops', '/admin/ratings', '/admin/reports', '/admin/integrations', '/admin/privacy', '/admin/settings'],
};
