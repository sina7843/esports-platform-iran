import { DomainError, SITE_SCOPE } from '@esp/contracts';
import type { Container } from '../container.js';
import type { CourseDoc, CourseSessionDoc } from '../db/collections-academy.js';

/** The owner while still a teacher, or a platform admin. */
export async function canManage(ct: Container, course: CourseDoc, actor: string | null): Promise<boolean> {
  if (!actor) return false;
  if (course.teacherId === actor && (await ct.acl.can(actor, 'course.teach', SITE_SCOPE))) return true;
  return ct.acl.can(actor, 'course.manage_any', SITE_SCOPE);
}
export async function managed(ct: Container, courseId: string, actor: string): Promise<CourseDoc> {
  const course = await ct.c.courses.findOne({ _id: courseId });
  if (!course) throw new DomainError('NOT_FOUND', 'course not found');
  if (!(await canManage(ct, course, actor))) throw new DomainError('FORBIDDEN', 'not your course');
  return course;
}
export async function managedSession(ct: Container, sessionId: string, actor: string): Promise<{ course: CourseDoc; session: CourseSessionDoc }> {
  const session = await ct.c.courseSessions.findOne({ _id: sessionId });
  if (!session) throw new DomainError('NOT_FOUND', 'session not found');
  return { session, course: await managed(ct, session.courseId, actor) };
}
/** Live controls, ingest details and class moderation belong to the teacher alone; an admin can only end a class. */
export async function taughtSession(ct: Container, sessionId: string, actor: string) {
  const r = await managedSession(ct, sessionId, actor);
  if (r.course.teacherId !== actor) throw new DomainError('FORBIDDEN', 'only the teacher runs the class');
  return r;
}
export async function isEnrolled(ct: Container, courseId: string, actor: string | null): Promise<boolean> {
  return !!actor && !!(await ct.c.enrollments.findOne({ _id: `${courseId}:${actor}`, state: 'active' }));
}
/** Members of a class: active students of a course that is not a draft, and whoever manages it. */
export async function memberSession(ct: Container, sessionId: string, actor: string) {
  const session = await ct.c.courseSessions.findOne({ _id: sessionId });
  const course = session && (await ct.c.courses.findOne({ _id: session.courseId }));
  if (!session || !course) throw new DomainError('NOT_FOUND', 'session not found');
  const manager = await canManage(ct, course, actor);
  if (!manager && (course.state === 'draft' || !(await isEnrolled(ct, course._id, actor)))) throw new DomainError('FORBIDDEN', 'enroll in the course first', course.state === 'published' ? { courseId: course._id } : undefined);
  return { session, course, manager };
}
