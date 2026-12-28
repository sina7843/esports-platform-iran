import { z } from 'zod';
import { patchOf } from './partial.js';

export const CourseModes = ['online', 'offline', 'hybrid'] as const;
export type CourseMode = (typeof CourseModes)[number];
export const CourseStates = ['draft', 'published', 'archived'] as const;
export type CourseState = (typeof CourseStates)[number];
export const SessionKinds = ['live', 'video'] as const;
export type SessionKind = (typeof SessionKinds)[number];
export const VideoTypes = ['video/mp4', 'video/webm', 'video/quicktime'] as const;
export const VIDEO_MAX_BYTES = 4 * 1024 ** 3;
export const VIDEO_CHUNK_BYTES = 8 * 1024 ** 2;

export const CourseCreateSchema = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(5000),
  mode: z.enum(CourseModes),
  gameId: z.string().min(1).max(64).nullable().default(null),
  coverFileId: z.string().min(1).max(64).nullable().default(null),
  capacity: z.number().int().min(1).max(10_000).nullable().default(null),
});
export const CoursePatchSchema = patchOf(CourseCreateSchema).extend({ expectedVersion: z.number().int().min(0) });
export const CourseStateSchema = z.object({ state: z.enum(['published', 'archived']) });

const SessionBase = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().max(2000).default(''),
  startsAt: z.iso.datetime().nullable().default(null),
});
export const SessionCreateSchema = SessionBase.extend({ kind: z.enum(SessionKinds) }).refine((s) => s.kind !== 'live' || s.startsAt, { message: 'a live session needs a start time', path: ['startsAt'] });
export const SessionPatchSchema = patchOf(SessionBase).extend({ order: z.number().int().min(0).max(1000).optional() });

export const VideoUploadStartSchema = z.object({ filename: z.string().trim().min(1).max(255), size: z.number().int().min(1).max(VIDEO_MAX_BYTES), contentType: z.enum(VideoTypes) });
export const ChunkQuerySchema = z.object({ offset: z.coerce.number().int().min(0) });
export const MuteSchema = z.object({ principalId: z.string().min(1).max(64), muted: z.boolean() });
