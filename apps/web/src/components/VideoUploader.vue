<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { VideoTypes, VideoUploadStartSchema } from '@esp/contracts';
import { QAlert, QBadge, QButton, QConfirmDialog, QFileUpload, QProgress, fa } from '@esp/ui';
import { academy, type CourseSession } from '../api/academy';
import { errorText, toClientError } from '../errors';
import { t } from '../i18n';
import { uploadVideo } from '../videoUpload';

/** The video of one session: upload, resume, processing state, removal. The page reloads the course on `changed`. */
const p = defineProps<{ session: CourseSession }>();
const emit = defineEmits<{ changed: [] }>();

const progress = ref<number | null>(null);
const failure = ref('');
const removing = ref(false);
const busy = ref(false);
let ac: AbortController | null = null;
const percent = computed(() => Math.floor((progress.value ?? 0) * 100));

const warn = (e: BeforeUnloadEvent) => e.preventDefault();
async function pick([file]: File[]) {
  if (!file || ac) return;
  failure.value = '';
  if (!VideoUploadStartSchema.safeParse({ filename: file.name, size: file.size, contentType: file.type }).success) {
    failure.value = t('acad.v.bad');
    return;
  }
  ac = new AbortController();
  progress.value = 0;
  window.addEventListener('beforeunload', warn);
  try {
    await uploadVideo(academy.video(p.session.id), file, (r) => { progress.value = r; }, ac.signal);
  } catch (e) {
    if (!ac.signal.aborted) {
      const { code } = toClientError(e);
      failure.value = code === 'UNSUPPORTED_MEDIA_TYPE' ? t('acad.v.bad') : errorText(code);
    }
  } finally {
    window.removeEventListener('beforeunload', warn);
    ac = null;
    progress.value = null;
    emit('changed');
  }
}
onBeforeUnmount(() => ac?.abort());

async function remove() {
  busy.value = true;
  failure.value = '';
  try {
    await academy.removeVideo(p.session.id);
  } catch (e) {
    failure.value = errorText(toClientError(e).code);
  } finally {
    busy.value = false;
    removing.value = false;
    emit('changed');
  }
}
</script>

<template>
  <div class="k-stack c-vu">
    <QAlert v-if="failure" tone="danger">{{ failure }}</QAlert>
    <template v-if="progress !== null">
      <QProgress size="thick" :value="percent" :label="t('acad.v.uploading')" :value-text="t('acad.v.percent', { n: fa(percent) })" />
      <p class="c-vu-note">{{ t('acad.v.keepOpen') }}</p>
      <div><QButton size="sm" variant="ghost" @click="ac?.abort()">{{ t('acad.v.stop') }}</QButton></div>
    </template>
    <template v-else-if="session.videoState === 'processing' || session.videoState === 'ready'">
      <div class="k-row">
        <QBadge :tone="session.videoState === 'ready' ? 'success' : 'info'">{{ t(`acad.v.${session.videoState}`) }}</QBadge>
        <QButton v-if="session.videoState === 'ready'" size="sm" variant="ghost" icon="eye" :href="`/academy/sessions/${encodeURIComponent(session.id)}`">{{ t('acad.v.watch') }}</QButton>
        <QButton size="sm" variant="ghost" icon="trash" @click="removing = true">{{ t('acad.v.remove') }}</QButton>
      </div>
      <p v-if="session.videoState === 'processing'" class="c-vu-note">{{ t('acad.v.processingNote') }}</p>
    </template>
    <template v-else>
      <QAlert v-if="session.videoState === 'failed'" tone="danger">{{ t('acad.v.failed') }}</QAlert>
      <QAlert v-if="session.videoState === 'uploading'" tone="warning">{{ t('acad.v.resume', { name: session.videoFile ?? '' }) }}</QAlert>
      <QFileUpload :id="`vu-${session.id}`" :label="t(session.videoState === 'uploading' ? 'acad.v.continue' : 'acad.v.pick')" :types-hint="t('acad.v.types')" :multiple="false" :accept="VideoTypes.join(',')" @files="pick" />
      <div v-if="session.videoState"><QButton size="sm" variant="ghost" icon="trash" @click="removing = true">{{ t('acad.v.discard') }}</QButton></div>
    </template>
    <QConfirmDialog v-model:open="removing" :require-reason="false" :title="t('acad.v.removeAsk')" :message="t('acad.v.removeNote')" :confirm-label="t('acad.v.removeYes')" :loading="busy" @confirm="remove" />
  </div>
</template>

<style scoped>
.c-vu { gap: var(--space-3); }
.c-vu-note { margin: 0; color: var(--ink-muted); font-size: var(--text-sm); }
</style>
