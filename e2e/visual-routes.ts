/** List pages per signed-in role; detail pages are found through their links. */
export const routes: Record<string, string[]> = {
  guest: ['/', '/events', '/rankings', '/rankings/formula', '/games', '/academy', '/news', '/recruitment', '/organizers', '/rules', '/search', '/verify', '/login', '/legal/terms', '/offline', '/403', '/no-such-page'],
  player: ['/account', '/account/profile', '/account/security', '/account/notifications', '/account/registrations', '/account/courses', '/account/certificates', '/account/calendar', '/account/settings', '/account/privacy', '/messages', '/support', '/teams'],
  captain: ['/team', '/teams'],
  organizer: ['/organizer', '/organizer/access', '/teach', '/referee', '/newsroom'],
  finance: ['/finance', '/finance/approvals'],
  admin: ['/admin', '/admin/users', '/admin/reviews', '/admin/tickets', '/admin/tasks', '/admin/ops', '/admin/ratings', '/admin/reports', '/admin/integrations', '/admin/privacy', '/admin/settings'],
};
