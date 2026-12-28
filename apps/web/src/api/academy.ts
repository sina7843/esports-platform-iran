import type { CourseMode, CourseState, SessionKind } from '@esp/contracts';
import type { UploadApi } from '../videoUpload';
import { request } from './client';

/** Academy endpoints: courses, sessions, enrollment, session videos. */
const enc = encodeURIComponent;
const at = (p: string) => `/academy${p}`;

export interface CourseCard {
  id: string; title: string; description: string; mode: CourseMode; gameId: string | null; coverFileId: string | null; coverUrl: string | null;
  capacity: number | null; enrolledCount: number; state: CourseState; teacher: { id: string; nickname: string | null }; publishedAt: string | null; version: number;
}
export interface CourseSession {
  id: string; kind: SessionKind; title: string; description: string; order: number; startsAt: string | null;
  liveState: 'idle' | 'ready' | 'live' | 'ended' | null; videoState: 'uploading' | 'processing' | 'ready' | 'failed' | null; durationSeconds: number | null;
  /** Only for whoever manages the course: the file of an unfinished upload. */
  videoFile?: string | null;
}
export interface CourseDetail extends CourseCard { enrolled: boolean; canManage: boolean; sessions: CourseSession[] }

export interface WatchSession {
  id: string; title: string; description: string; kind: SessionKind; startsAt: string | null; course: { id: string; title: string; mode: CourseMode; teacherId: string }; canManage: boolean;
  video: { state: NonNullable<CourseSession['videoState']>; playerUrl: string | null; durationSeconds: number | null } | null;
  live: { state: NonNullable<CourseSession['liveState']>; playerUrl: string | null; startedAt: string | null } | null;
  /** False for an admin who only reads. */
  canChat: boolean; muted: boolean; simulated: boolean;
  /** Only for the teacher of the course. */
  mutedIds?: string[];
}

export interface CourseBody { title: string; description: string; mode: CourseMode; gameId: string | null; coverFileId: string | null; capacity: number | null }
export interface SessionBody { title: string; description: string; startsAt: string | null }

export const academy = {
  courses: () => request<{ items: CourseCard[] }>('GET', at('/courses')),
  mine: () => request<{ items: CourseCard[] }>('GET', at('/my-courses')),
  teaching: () => request<{ items: CourseCard[] }>('GET', at('/teaching')),
  course: (id: string) => request<CourseDetail>('GET', at(`/courses/${enc(id)}`)),
  create: (body: CourseBody) => request<CourseDetail>('POST', at('/courses'), { body }),
  update: (id: string, body: CourseBody & { expectedVersion: number }) => request<CourseDetail>('PATCH', at(`/courses/${enc(id)}`), { body }),
  setState: (id: string, state: 'published' | 'archived') => request<CourseDetail>('POST', at(`/courses/${enc(id)}/state`), { body: { state } }),
  enroll: (id: string) => request<unknown>('POST', at(`/courses/${enc(id)}/enrollment`)),
  withdraw: (id: string) => request<unknown>('DELETE', at(`/courses/${enc(id)}/enrollment`)),
  addSession: (id: string, body: SessionBody & { kind: SessionKind }) => request<{ id: string }>('POST', at(`/courses/${enc(id)}/sessions`), { body }),
  updateSession: (id: string, body: Partial<SessionBody> & { order?: number }) => request<unknown>('PATCH', at(`/sessions/${enc(id)}`), { body }),
  removeSession: (id: string) => request<unknown>('DELETE', at(`/sessions/${enc(id)}`)),
  session: (id: string) => request<WatchSession>('GET', at(`/sessions/${enc(id)}`)),
  /** prepare, start, finish; cancel goes back from prepared. */
  liveStep: (id: string, step: 'prepare' | 'cancel' | 'start' | 'finish') => request<unknown>('POST', at(`/sessions/${enc(id)}/live/${step}`)),
  ingest: (id: string) => request<{ ingestUrl: string | null; status: 'live' | 'offline' | 'unknown' }>('GET', at(`/sessions/${enc(id)}/live/ingest`)),
  mute: (id: string, principalId: string, muted: boolean) => request<unknown>('POST', at(`/sessions/${enc(id)}/mute`), { body: { principalId, muted } }),
  hideMessage: (id: string, messageId: string) => request<unknown>('POST', at(`/sessions/${enc(id)}/messages/${enc(messageId)}/hide`)),
  removeVideo: (id: string) => request<unknown>('DELETE', at(`/sessions/${enc(id)}/video`)),
  video: (id: string): UploadApi => ({
    start: (body) => request('POST', at(`/sessions/${enc(id)}/video`), { body }),
    chunk: (offset, raw, signal) => request('PATCH', at(`/sessions/${enc(id)}/video`), { raw, query: { offset }, signal }),
    complete: () => request('POST', at(`/sessions/${enc(id)}/video/complete`)),
  }),
};
