<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { QAlert, QBadge, QButton, QCard, QTextField, formatJalali, useToast } from '@esp/ui';
import { academy, type WatchSession } from '../api/academy';
import { esp06 } from '../api/esp06';
import { errorText, toClientError } from '../errors';
import { t } from '../i18n';
import { session as auth } from '../session';
import { textError } from '../validators';

/** Chat of one live class. The page owns the event feed and calls `refresh`; the server decides who reads and writes. */
const p = defineProps<{ session: WatchSession }>();
const emit = defineEmits<{ changed: [] }>();
const { push } = useToast();
const me = computed(() => auth.me?.principal.id);
const teaches = computed(() => me.value === p.session.course.teacherId);
const isMuted = (id: string) => !!p.session.mutedIds?.includes(id);

type Message = Awaited<ReturnType<typeof esp06.roomMessages>>['items'][number];
const room = computed(() => `cls:${p.session.id}`);
const messages = ref<Message[]>([]);
const failure = ref('');
const offline = ref(''); // clears itself with the next good load
const log = ref<HTMLElement | null>(null);
let asked = 0;
/** Keeps the reader's place: scrolls down only from the bottom, or after their own message. */
async function refresh(toEnd = false) {
  const mine = ++asked;
  try {
    const items = (await esp06.roomMessages(room.value)).items.reverse();
    offline.value = '';
    if (mine !== asked) return; // a newer answer is on its way
    const el = log.value;
    const follow = toEnd || !el || el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    messages.value = items;
    await nextTick();
    if (follow && log.value) log.value.scrollTop = log.value.scrollHeight;
  } catch (e) {
    offline.value = errorText(toClientError(e).code);
  }
}
defineExpose({ refresh });
onMounted(() => void refresh(true));

/** Why there is no input, or null when the viewer may write. */
const closed = computed(() => {
  if (!p.session.canChat) return t('acad.c.readOnly');
  if (p.session.live?.state === 'ended') return t('acad.c.over');
  if (p.session.live?.state !== 'live') return t('acad.c.soon');
  return p.session.muted ? t('acad.c.muted') : null;
});

const text = ref('');
const tried = ref(false);
const sending = ref(false);
const textErr = computed(() => (tried.value ? textError(text.value, 1, 1000) : undefined));
async function send() {
  tried.value = true;
  if (sending.value || textError(text.value, 1, 1000)) return;
  sending.value = true;
  failure.value = '';
  try {
    await esp06.sendRoom(room.value, text.value.trim());
    text.value = '';
    tried.value = false;
    await refresh(true);
  } catch (e) {
    failure.value = errorText(toClientError(e).code);
    emit('changed'); // the class may have ended or the teacher may have muted this person
  } finally {
    sending.value = false;
  }
}

const busy = ref(false);
async function act(fn: () => Promise<unknown>, done?: string) {
  if (busy.value) return;
  busy.value = true;
  failure.value = '';
  try {
    await fn();
    if (done) push({ tone: 'success', message: done });
  } catch (e) {
    failure.value = errorText(toClientError(e).code);
  } finally {
    busy.value = false;
  }
}
const hide = (m: Message) => act(async () => { await academy.hideMessage(p.session.id, m._id); await refresh(); });
const mute = (m: Message) => act(async () => { await academy.mute(p.session.id, m.principalId, !isMuted(m.principalId)); emit('changed'); });
const report = (m: Message) => act(() => esp06.report('chat', m._id, 'reported from class chat'), t('fv.reported'));
</script>

<template>
  <QCard padding="none">
    <section class="p-cc" :aria-label="t('acad.c.title')">
      <h2 class="p-cc-h">{{ t('acad.c.title') }}</h2>
      <div ref="log" class="p-cc-log" role="log" aria-live="polite" tabindex="0" :aria-label="t('acad.c.title')">
        <p v-if="!messages.length" class="p-cc-muted">{{ t('acad.c.empty') }}</p>
        <ol v-else>
          <li v-for="m in messages" :key="m._id" :class="{ 'p-cc-mine': m.principalId === me }">
            <span class="p-cc-meta">
              <bdi>{{ m.nickname ?? '—' }}</bdi>
              <QBadge v-if="m.principalId === session.course.teacherId" tone="info">{{ t('acad.c.teacher') }}</QBadge>
              <QBadge v-if="isMuted(m.principalId)" tone="neutral">{{ t('acad.c.isMuted') }}</QBadge>
              {{ formatJalali(m.createdAt, 'time') }}
            </span>
            <p v-if="m.removed" class="p-cc-muted">{{ t('live.removed') }}</p>
            <p v-else-if="m.blocked" class="p-cc-muted">{{ t('msg.blocked') }}</p>
            <p v-else class="p-cc-text" dir="auto">{{ m.text }}</p>
            <span v-if="teaches || (m.principalId !== me && !m.removed)" class="p-cc-acts">
              <template v-if="teaches">
                <QButton v-if="!m.removed" variant="ghost" size="sm" icon="trash" :disabled="busy" @click="hide(m)">{{ t('acad.c.hide') }}</QButton>
                <QButton v-if="m.principalId !== me" variant="ghost" size="sm" icon="ban" :disabled="busy" @click="mute(m)">{{ t(isMuted(m.principalId) ? 'acad.c.unmute' : 'acad.c.mute') }}</QButton>
              </template>
              <QButton v-else variant="ghost" size="sm" icon="flag" :disabled="busy" @click="report(m)">{{ t('live.report') }}</QButton>
            </span>
          </li>
        </ol>
      </div>
      <QAlert v-if="failure || offline" tone="danger">{{ failure || offline }}</QAlert>
      <p v-if="closed" class="p-cc-closed">{{ closed }}</p>
      <form v-else class="p-cc-form" novalidate @submit.prevent="send">
        <QTextField id="cc-text" v-model="text" :label="t('acad.c.write')" hide-label :placeholder="t('acad.c.write')" multiline :rows="2" :max-length="1000" :error="textErr" @keydown.enter.exact.prevent="send" />
        <QButton type="submit" variant="primary" icon="send" :loading="sending">{{ t('live.send') }}</QButton>
      </form>
    </section>
  </QCard>
</template>

<style scoped>
.p-cc { display: flex; flex-direction: column; }
.p-cc-h { margin: 0; padding: var(--space-3) var(--space-4); border-block-end: 1px solid var(--line); font-size: var(--text-md); }
.p-cc-log { block-size: clamp(260px, 50vh, 520px); padding: var(--space-3) var(--space-4); overflow-y: auto; overscroll-behavior: contain; }
.p-cc-log ol { display: flex; flex-direction: column; gap: var(--space-3); margin: 0; padding: 0; list-style: none; }
.p-cc-log li { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-1); }
.p-cc-meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); color: var(--ink-muted); font-size: var(--text-micro); }
.p-cc-text { margin: 0; padding: var(--space-2) var(--space-3); border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--surface-sunken); white-space: pre-wrap; overflow-wrap: anywhere; }
.p-cc-mine .p-cc-text { border-color: var(--green-line); background: var(--green-soft); }
.p-cc-acts { display: flex; flex-wrap: wrap; }
.p-cc-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-sm); }
.p-cc-closed { margin: 0; padding: var(--space-4); border-block-start: 1px solid var(--line); color: var(--ink-muted); }
.p-cc-form { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: var(--space-3); padding: var(--space-3) var(--space-4); border-block-start: 1px solid var(--line); }
</style>
