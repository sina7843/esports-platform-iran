import { z } from 'zod';

type NoDefault<T> = T extends z.ZodDefault<infer I> ? I : T;

/**
 * PATCH body from a create schema. Unlike `.partial()`, absent keys stay absent: zod 4 still fills an inner
 * `.default()` under `.optional()`, which made every partial update overwrite unmentioned stored fields.
 */
export function patchOf<Shape extends z.ZodRawShape>(schema: z.ZodObject<Shape>): z.ZodObject<{ -readonly [K in keyof Shape]: z.ZodOptional<NoDefault<Shape[K]>> }> {
  const shape = Object.fromEntries(Object.entries(schema.shape).map(([k, v]) => [k, (v instanceof z.ZodDefault ? (v.unwrap() as z.ZodType) : (v as z.ZodType)).optional()]));
  return z.object(shape) as never;
}
