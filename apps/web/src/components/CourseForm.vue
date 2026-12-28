<script setup lang="ts">
import { computed, ref } from 'vue';
import { CourseCreateSchema, CourseModes, type CourseMode } from '@esp/contracts';
import { QAlert, QButton, QFileUpload, QSelect, QTextField } from '@esp/ui';
import type { CourseBody, CourseCard } from '../api/academy';
import { esp02 } from '../api/esp02';
import { esp03 } from '../api/esp03';
import { errorText, toClientError } from '../errors';
import { t } from '../i18n';
import { useLoad } from '../useLoad';
import { clean, contractErrors, fileProblem, toInt } from '../validators';

/** One form for creating and editing a course; validation is the API's own schema. */
const p = defineProps<{ course?: CourseCard; submitLabel: string; save: (body: CourseBody) => Promise<unknown> }>();
const f = ref({ title: p.course?.title ?? '', description: p.course?.description ?? '', mode: (p.course?.mode ?? 'online') as string, gameId: p.course?.gameId ?? '', capacity: p.course?.capacity ? String(p.course.capacity) : '' });
const coverId = ref(p.course?.coverFileId ?? null);
const cover = ref<File | null>(null);
const coverErr = ref<string>();
const touched = ref(false);
const busy = ref(false);
const failure = ref('');
const games = useLoad(() => esp02.games({}));
const gameOptions = computed(() => [{ value: '', label: t('acad.f.noGame') }, ...(games.data.value?.items ?? []).map((g) => ({ value: g.id, label: g.title }))]);

const capacity = computed(() => (clean(f.value.capacity) ? toInt(f.value.capacity, 1, 10_000) : null));
const problems = computed(() => {
  const e = contractErrors(CourseCreateSchema, { title: f.value.title, description: f.value.description, mode: f.value.mode });
  if (clean(f.value.capacity) && capacity.value === null) e['capacity'] = t('acad.f.capacityErr');
  return e;
});
const errs = computed<Record<string, string>>(() => (touched.value ? problems.value : {}));

const TYPES = ['image/jpeg', 'image/png', 'image/webp'];
function pick(files: File[]) {
  const file = files[0];
  if (!file) return;
  coverErr.value = fileProblem(file, TYPES, 8 * 1024 * 1024) ? t('acad.f.coverBad') : undefined;
  cover.value = coverErr.value ? null : file;
}
async function submit() {
  touched.value = true;
  if (busy.value || Object.keys(problems.value).length) return;
  busy.value = true;
  failure.value = '';
  try {
    if (cover.value) {
      coverId.value = (await esp03.uploadFile(cover.value, { visibility: 'public', scopeType: 'site', scopeId: 'site', retentionClass: 'media_public' })).id;
      cover.value = null; // a retry after a failed save must not upload again
    }
    await p.save({ title: f.value.title.trim(), description: f.value.description.trim(), mode: f.value.mode as CourseMode, gameId: f.value.gameId || null, coverFileId: coverId.value, capacity: capacity.value });
    touched.value = false;
  } catch (e) {
    failure.value = errorText(toClientError(e).code);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="k-stack" novalidate @submit.prevent="submit">
    <QTextField id="co-title" v-model="f.title" :label="t('acad.f.title')" required :max-length="120" :error="errs['title']" />
    <QTextField id="co-desc" v-model="f.description" :label="t('acad.f.desc')" required multiline :rows="5" :max-length="5000" :error="errs['description']" />
    <QSelect id="co-mode" v-model="f.mode" :label="t('acad.f.mode')" :hint="t('acad.f.modeHint')" :disabled="!!p.course && p.course.enrolledCount > 0" :options="CourseModes.map((m) => ({ value: m, label: t(`acad.mode.${m}`) }))" />
    <QSelect id="co-game" v-model="f.gameId" :label="t('acad.f.game')" :options="gameOptions" />
    <QTextField id="co-cap" v-model="f.capacity" :label="t('acad.f.capacity')" :hint="t('acad.f.capacityHint')" input-mode="numeric" ltr :error="errs['capacity']" />
    <QFileUpload id="co-cover" :label="t('acad.f.cover')" :types-hint="t('acad.f.coverTypes')" :multiple="false" :accept="TYPES.join(',')" :error="coverErr" :files="cover ? [{ name: cover.name, size: cover.size, scanState: 'pending' }] : []" @files="pick" @remove="cover = null" />
    <div v-if="coverId && !cover"><QButton size="sm" variant="ghost" icon="trash" @click="coverId = null">{{ t('acad.f.coverRemove') }}</QButton></div>
    <QAlert v-if="failure" tone="danger">{{ failure }}</QAlert>
    <div><QButton type="submit" variant="primary" :loading="busy">{{ p.submitLabel }}</QButton></div>
  </form>
</template>
