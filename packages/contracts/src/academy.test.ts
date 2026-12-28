import { describe, expect, it } from 'vitest';
import { CoursePatchSchema, SessionCreateSchema, rolePermissions, roleScopeTypes } from './index.js';

describe('academy contracts', () => {
  it('teacher is a site role that cannot manage other courses', () => {
    expect(roleScopeTypes.teacher).toEqual(['site']);
    expect(rolePermissions.teacher).toContain('course.teach');
    expect(rolePermissions.teacher).not.toContain('course.manage_any');
    expect(rolePermissions.platform_admin).toContain('course.manage_any');
  });
  it('a live session needs a start time', () => {
    expect(SessionCreateSchema.safeParse({ title: 'جلسه ۱', kind: 'live' }).success).toBe(false);
    expect(SessionCreateSchema.safeParse({ title: 'جلسه ۱', kind: 'video' }).success).toBe(true);
  });
  it('a patch leaves absent fields absent', () => {
    expect(CoursePatchSchema.parse({ expectedVersion: 0 })).toEqual({ expectedVersion: 0 });
  });
});
