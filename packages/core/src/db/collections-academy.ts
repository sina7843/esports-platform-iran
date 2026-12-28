import type { Collection, Db } from 'mongodb';
import type { CourseMode, CourseState, SessionKind } from '@esp/contracts';

export interface CourseDoc {
  _id: string; teacherId: string; title: string; description: string; mode: CourseMode;
  gameId: string | null; coverFileId: string | null; capacity: number | null;
  state: CourseState; enrolledCount: number; publishedAt: string | null;
  createdAt: string; updatedAt: string; version: number;
}
export interface SessionVideo {
  state: 'uploading' | 'processing' | 'ready' | 'failed';
  uploadId: string; videoId: string | null; filename: string; size: number;
  playerUrl: string | null; durationSeconds: number | null; updatedAt: string;
}
/** The ingest key is never stored: it is read from the provider when the teacher asks. */
export interface SessionLive {
  state: 'idle' | 'ready' | 'live' | 'ended';
  streamId: string | null; playerUrl: string | null;
  preparedAt: string | null; startedAt: string | null; endedAt: string | null;
}
export interface CourseSessionDoc {
  _id: string; courseId: string; kind: SessionKind; title: string; description: string; order: number;
  startsAt: string | null; live: SessionLive | null; video: SessionVideo | null; mutedIds: string[];
  createdAt: string; updatedAt: string;
}
export interface EnrollmentDoc { _id: string; courseId: string; principalId: string; state: 'active' | 'withdrawn'; enrolledAt: string; withdrawnAt: string | null }

export interface AcademyCollections { courses: Collection<CourseDoc>; courseSessions: Collection<CourseSessionDoc>; enrollments: Collection<EnrollmentDoc> }
export const academyCollectionNames = { courses: 'courses', courseSessions: 'course_sessions', enrollments: 'course_enrollments' } as const;
export function academyCollections(db: Db): AcademyCollections {
  const n = academyCollectionNames;
  return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, db.collection(v)])) as unknown as AcademyCollections;
}
