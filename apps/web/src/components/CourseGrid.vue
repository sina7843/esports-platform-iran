<script setup lang="ts">
import { QBadge, QCard, QIcon, fa } from '@esp/ui';
import type { CourseCard } from '../api/academy';
import { t } from '../i18n';

/** Course cards shared by the academy list, "my courses" and the teaching panel. */
const p = defineProps<{ courses: CourseCard[]; base: '/academy' | '/teach'; showState?: boolean }>();
const seats = (c: CourseCard) => (c.capacity === null ? t('acad.students', { n: fa(c.enrolledCount) }) : c.enrolledCount >= c.capacity ? t('acad.full') : t('acad.seats', { n: fa(c.capacity - c.enrolledCount) }));
</script>

<template>
  <ul class="k-grid p-cg">
    <li v-for="c in p.courses" :key="c.id">
      <QCard padding="none" :href="`${p.base}/${encodeURIComponent(c.id)}`" class="p-cg-card">
        <div class="p-cg-cover">
          <img v-if="c.coverUrl" :src="c.coverUrl" alt="" loading="lazy" decoding="async" />
          <QIcon v-else name="play" :size="32" />
        </div>
        <div class="p-cg-body">
          <div class="k-row">
            <QBadge :tone="c.mode === 'online' ? 'red' : c.mode === 'offline' ? 'info' : 'green'">{{ t(`acad.mode.${c.mode}`) }}</QBadge>
            <QBadge v-if="p.showState" :tone="c.state === 'published' ? 'success' : 'neutral'">{{ t(`acad.state.${c.state}`) }}</QBadge>
          </div>
          <h2 class="p-cg-title"><bdi>{{ c.title }}</bdi></h2>
          <p class="p-cg-meta">{{ t('acad.teacher', { name: c.teacher.nickname ?? '—' }) }}</p>
          <p class="p-cg-meta">{{ seats(c) }}</p>
        </div>
      </QCard>
    </li>
  </ul>
</template>

<style scoped>
.p-cg { margin: 0; padding: 0; list-style: none; }
.p-cg-card { display: block; block-size: 100%; overflow: hidden; color: inherit; text-decoration: none; }
.p-cg-cover { display: grid; place-items: center; aspect-ratio: 16 / 9; background: var(--surface-sunken); color: var(--ink-subtle); }
.p-cg-cover img { inline-size: 100%; block-size: 100%; object-fit: cover; }
.p-cg-body { display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-4) var(--space-5) var(--space-5); }
.p-cg-title { margin: 0; font-size: var(--text-lg); line-height: 1.6; overflow-wrap: anywhere; }
.p-cg-meta { margin: 0; color: var(--ink-muted); font-size: var(--text-sm); }
</style>
