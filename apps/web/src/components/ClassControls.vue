<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { QAlert, QBadge, QButton, QCard, QCode, QConfirmDialog } from '@esp/ui';
import { academy, type WatchSession } from '../api/academy';
import { errorText, toClientError } from '../errors';
import { t } from '../i18n';

/** The teacher's side of a live class: prepare, stream details for OBS, start and finish. A site admin can only end it. */
const p = defineProps<{ session: WatchSession; teaches: boolean }>();
const emit = defineEmits<{ changed: [] }>();
const state = computed(() => p.session.live?.state);
const streaming = computed(() => p.teaches && (state.value === 'ready' || state.value === 'live'));

const busy = ref(false);
const failure = ref('');
const asking = ref<'start' | 'finish' | null>(null);
async function step(name: Parameters<typeof academy.liveStep>[1]) {
  if (busy.value) return;
  busy.value = true;
  failure.value = '';
  try {
    await academy.liveStep(p.session.id, name);
  } catch (e) {
    failure.value = errorText(toClientError(e).code);
  } finally {
    asking.value = null;
    busy.value = false;
    emit('changed');
  }
}

// ---- stream details; they stay in memory only while the class needs them
const ingest = ref<Awaited<ReturnType<typeof academy.ingest>> | null>(null);
const keyShown = ref(false);
const signal = computed(() => ingest.value?.status ?? 'unknown');
/** OBS wants the address and the stream key apart; the key is the last part of the address. */
const parts = computed(() => {
  const url = ingest.value?.ingestUrl;
  const cut = url?.lastIndexOf('/') ?? -1;
  return url && cut > 0 ? { server: url.slice(0, cut), streamKey: url.slice(cut + 1) } : null;
});
async function check() {
  if (!streaming.value || document.visibilityState === 'hidden') return;
  try {
    const r = await academy.ingest(p.session.id);
    if (streaming.value) ingest.value = r;
  } catch {
    if (ingest.value) ingest.value = { ...ingest.value, status: 'unknown' };
  }
}
watch(streaming, (on) => {
  if (on) void check();
  else { ingest.value = null; keyShown.value = false; }
}, { immediate: true });
const timer = setInterval(() => void check(), 10_000);
onUnmounted(() => clearInterval(timer));

const guide = computed(() => [t('acad.l.g1'), t('acad.l.g2'), t('acad.l.g3'), t('acad.l.g4'), ...(p.session.course.mode === 'hybrid' ? [t('acad.l.gRecord')] : [])]);
</script>

<template>
  <QCard v-if="teaches ? state && state !== 'ended' : state === 'live'">
    <section class="k-stack" :aria-label="t('acad.l.title')">
      <div class="k-row p-ck-head">
        <h2 class="p-ck-h">{{ t('acad.l.title') }}</h2>
        <QBadge v-if="streaming" role="status" :tone="signal === 'live' ? 'success' : signal === 'offline' ? 'warning' : 'neutral'">{{ t(`acad.l.sig.${signal}`) }}</QBadge>
      </div>
      <QAlert v-if="failure" tone="danger">{{ failure }}</QAlert>
      <template v-if="state === 'idle'">
        <p class="p-ck-note">{{ t('acad.l.prepareNote') }}</p>
        <div><QButton variant="primary" icon="broadcast" :loading="busy" @click="step('prepare')">{{ t('acad.l.prepare') }}</QButton></div>
      </template>
      <template v-else>
        <template v-if="teaches">
          <div v-if="parts" class="p-ck-grid">
            <div class="p-ck-f"><span>{{ t('acad.l.server') }}</span><QCode :value="parts.server" copy wrap /></div>
            <div class="p-ck-f">
              <span>{{ t('acad.l.key') }}</span>
              <QCode v-if="keyShown" :value="parts.streamKey" copy wrap />
              <div><QButton variant="secondary" size="sm" icon="eye" @click="keyShown = !keyShown">{{ t(keyShown ? 'acad.l.hideKey' : 'acad.l.showKey') }}</QButton></div>
            </div>
          </div>
          <p v-else class="p-ck-note">{{ t('acad.l.noAddress') }}</p>
          <p class="p-ck-note">{{ t('acad.l.keyNote') }}</p>
          <details :open="state === 'ready'">
            <summary>{{ t('acad.l.guide') }}</summary>
            <ol class="p-ck-guide"><li v-for="g in guide" :key="g">{{ g }}</li></ol>
          </details>
        </template>
        <p v-else class="p-ck-note">{{ t('acad.l.adminNote') }}</p>
        <div class="k-row">
          <template v-if="state === 'ready'">
            <QButton variant="primary" icon="play" :disabled="busy" @click="asking = 'start'">{{ t('acad.l.start') }}</QButton>
            <QButton variant="ghost" :disabled="busy" @click="step('cancel')">{{ t('acad.l.cancel') }}</QButton>
          </template>
          <QButton v-else variant="secondary" icon="x-circle" :disabled="busy" @click="asking = 'finish'">{{ t('acad.l.finish') }}</QButton>
        </div>
      </template>
      <QConfirmDialog :open="asking === 'start'" :require-reason="false" tone="primary" :title="t('acad.l.startAsk')" :message="t('acad.l.startNote')" :consequences="signal === 'live' ? undefined : [t('acad.l.startNoSignal')]" :confirm-label="t('acad.l.start')" :loading="busy" @update:open="asking = null" @confirm="step('start')" />
      <QConfirmDialog :open="asking === 'finish'" :require-reason="false" :title="t('acad.l.finishAsk')" :message="t('acad.l.finishNote')" :confirm-label="t('acad.l.finish')" :loading="busy" @update:open="asking = null" @confirm="step('finish')" />
    </section>
  </QCard>
</template>

<style scoped>
.p-ck-head { justify-content: space-between; }
.p-ck-h { margin: 0; font-size: var(--text-md); }
.p-ck-note { margin: 0; color: var(--ink-muted); font-size: var(--text-sm); }
.p-ck-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: var(--space-4); }
.p-ck-f { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-2); min-inline-size: 0; font-size: var(--text-sm); }
.p-ck-guide { margin: var(--space-2) 0 0; padding-inline-start: var(--space-5); line-height: 2; }
summary { min-block-size: 32px; cursor: pointer; font-weight: 700; }
</style>
