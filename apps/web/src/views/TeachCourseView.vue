<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { SessionCreateSchema, type SessionKind } from '@esp/contracts';
import { QAlert, QBadge, QButton, QCard, QConfirmDialog, QContainer, QDataState, QDateField, QPageHeader, QSection, QSelect, QTextField, formatJalali, useToast } from '@esp/ui';
import { academy, type CourseBody, type CourseSession } from '../api/academy';
import CourseForm from '../components/CourseForm.vue';
import VideoUploader from '../components/VideoUploader.vue';
import { errorText, toClientError } from '../errors';
import { t } from '../i18n';
import { can, session } from '../session';
import { useDataState } from '../useDataState';
import { useLoad } from '../useLoad';
import { contractErrors, toInstant } from '../validators';

/** Teaching panel for one course: details, sessions, publish and archive. */
const id = String(useRoute().params['id']);
const { data: course, loading, error, load } = useLoad(() => academy.course(id));
const ds = useDataState({ loading: computed(() => loading.value && !course.value), error });
const { push } = useToast();
const busy = ref(false);
const failure = ref('');
async function act(fn: () => Promise<unknown>): Promise<boolean> {
  if (busy.value) return false;
  busy.value = true;
  failure.value = '';
  try {
    await fn();
    await load();
    return true;
  } catch (e) {
    failure.value = errorText(toClientError(e).code);
    return false;
  } finally {
    busy.value = false;
  }
}
const canPublish = computed(() => course.value?.state === 'draft' || (course.value?.state === 'archived' && can('course.manage_any')));
const archiving = ref(false);
const setState = async (s: 'published' | 'archived') => { await act(() => academy.setState(id, s)); archiving.value = false; };
async function save(body: CourseBody) {
  await academy.update(id, { ...body, expectedVersion: course.value!.version });
  push({ tone: 'success', message: t('acad.saved'), duration: 3000 });
  await load();
}

// ---- videos
const takesVideo = (x: CourseSession) => x.kind === 'video' || (course.value?.mode === 'hybrid' && x.liveState === 'ended');
const poll = setInterval(() => { if (course.value?.sessions.some((x) => x.videoState === 'processing')) void load(); }, 15_000);
onUnmounted(() => clearInterval(poll));

// ---- sessions
const kinds = computed<SessionKind[]>(() => (course.value?.mode === 'online' ? ['live'] : course.value?.mode === 'offline' ? ['video'] : ['live', 'video']));
const editing = ref<CourseSession | null>(null);
const removing = ref<CourseSession | null>(null);
const blank = () => ({ title: '', description: '', kind: '', startsAt: null as string | null });
const s = ref(blank());
const touched = ref(false);
const kind = computed(() => editing.value?.kind ?? (kinds.value.includes(s.value.kind as SessionKind) ? (s.value.kind as SessionKind) : kinds.value[0]!));
const body = computed(() => ({ title: s.value.title.trim(), description: s.value.description.trim(), startsAt: kind.value === 'live' ? toInstant(s.value.startsAt) : null }));
const problems = computed(() => {
  const e = contractErrors(SessionCreateSchema, { ...body.value, kind: kind.value });
  if (kind.value === 'live' && !body.value.startsAt) e['startsAt'] = t('acad.f.startsErr');
  return e;
});
const errs = computed<Record<string, string>>(() => (touched.value ? problems.value : {}));
function reset() { editing.value = null; s.value = blank(); touched.value = false; }
function edit(x: CourseSession) {
  editing.value = x;
  s.value = { title: x.title, description: x.description, kind: x.kind, startsAt: x.startsAt };
  touched.value = false;
}
async function saveSession() {
  touched.value = true;
  if (Object.keys(problems.value).length) return;
  const cur = editing.value;
  if (await act(() => (cur ? academy.updateSession(cur.id, body.value) : academy.addSession(id, { ...body.value, kind: kind.value })))) reset();
}
/** Swaps the order numbers of two neighbours. */
const move = (i: number, by: 1 | -1) => act(async () => {
  const list = course.value!.sessions;
  const a = list[i]!;
  const b = list[i + by]!;
  await academy.updateSession(a.id, { order: b.order });
  await academy.updateSession(b.id, { order: a.order });
});
async function remove() {
  const x = removing.value!;
  if (await act(() => academy.removeSession(x.id)) && editing.value?.id === x.id) reset();
  removing.value = null;
}
</script>

<template>
  <QContainer>
    <QDataState v-if="!course" page v-bind="ds.props.value" skeleton="rows" @retry="load" />
    <QDataState v-else-if="!course.canManage" page state="forbidden" />
    <div v-else class="k-stack p-tc">
      <QPageHeader compact :title="course.title" :breadcrumb="[{ label: t('acad.teach'), href: '/teach' }, { label: course.title }]" :status="{ label: t(`acad.state.${course.state}`), tone: course.state === 'published' ? 'success' : 'neutral' }">
        <template #actions>
          <QButton v-if="course.state !== 'draft'" variant="secondary" icon="eye" :href="`/academy/${encodeURIComponent(course.id)}`">{{ t('acad.open') }}</QButton>
          <QButton v-if="canPublish" variant="primary" :loading="busy" :disabled="!course.sessions.length" @click="setState('published')">{{ t('acad.publish') }}</QButton>
          <QButton v-if="course.state === 'published'" variant="secondary" :disabled="busy" @click="archiving = true">{{ t('acad.archive') }}</QButton>
        </template>
      </QPageHeader>
      <QAlert v-if="course.teacher.id !== session.me?.principal.id" tone="info">{{ t('acad.adminNote') }}</QAlert>
      <QAlert v-if="canPublish && !course.sessions.length" tone="info">{{ t('acad.publishNeeds') }}</QAlert>
      <QAlert v-if="failure" tone="danger">{{ failure }}</QAlert>

      <QSection id="sessions" small :title="t('acad.sessions')">
        <QCard padding="none">
          <p v-if="!course.sessions.length" class="p-tc-none">{{ t('acad.noSessions') }}</p>
          <ol v-else class="p-tc-list">
            <li v-for="(x, i) in course.sessions" :key="x.id">
              <span class="p-tc-s"><strong><bdi>{{ x.title }}</bdi></strong><span v-if="x.startsAt" class="p-tc-muted">{{ formatJalali(x.startsAt, 'datetime') }}</span></span>
              <QBadge :tone="x.kind === 'live' ? 'red' : 'info'">{{ x.liveState === 'live' ? t('acad.l.now') : t(`acad.kind.${x.kind}`) }}</QBadge>
              <QButton v-if="x.kind === 'live' && course.state !== 'draft'" size="sm" variant="secondary" icon="broadcast" :href="`/academy/sessions/${encodeURIComponent(x.id)}`" :aria-label="t('acad.l.enterOf', { name: x.title })">{{ t('acad.l.enter') }}</QButton>
              <span class="k-row">
                <QButton icon-only size="sm" variant="ghost" icon="chevron-up" :disabled="busy || i === 0" :aria-label="t('acad.up', { name: x.title })" @click="move(i, -1)" />
                <QButton icon-only size="sm" variant="ghost" icon="chevron-down" :disabled="busy || i === course.sessions.length - 1" :aria-label="t('acad.down', { name: x.title })" @click="move(i, 1)" />
                <QButton icon-only size="sm" variant="ghost" icon="edit" :disabled="busy" :aria-label="t('acad.editOf', { name: x.title })" @click="edit(x)" />
                <QButton icon-only size="sm" variant="ghost" icon="trash" :disabled="busy" :aria-label="t('acad.removeOf', { name: x.title })" @click="removing = x" />
              </span>
              <VideoUploader v-if="takesVideo(x)" class="p-tc-video" :session="x" @changed="load" />
            </li>
          </ol>
        </QCard>
        <QCard class="p-tc-form">
          <form class="k-stack" novalidate @submit.prevent="saveSession">
            <h3 class="p-tc-h">{{ editing ? t('acad.editSession') : t('acad.addSession') }}</h3>
            <QSelect v-if="!editing && kinds.length > 1" id="se-kind" :model-value="kind" :label="t('acad.f.kind')" :options="kinds.map((k) => ({ value: k, label: t(`acad.kind.${k}`) }))" @update:model-value="s.kind = $event ?? ''" />
            <QTextField id="se-title" v-model="s.title" :label="t('acad.f.title')" required :max-length="120" :error="errs['title']" />
            <QTextField id="se-desc" v-model="s.description" :label="t('acad.f.desc')" multiline :rows="3" :max-length="2000" :error="errs['description']" />
            <QDateField v-if="kind === 'live'" id="se-start" v-model="s.startsAt" with-time required :label="t('acad.f.startsAt')" :error="errs['startsAt']" />
            <div class="k-row">
              <QButton type="submit" variant="secondary" :icon="editing ? 'check' : 'plus'" :loading="busy">{{ editing ? t('acad.save') : t('acad.addSession') }}</QButton>
              <QButton v-if="editing" variant="ghost" @click="reset">{{ t('acad.cancel') }}</QButton>
            </div>
          </form>
        </QCard>
      </QSection>

      <QSection id="details" small :title="t('acad.edit')"><QCard><CourseForm :key="course.version" :course="course" :submit-label="t('acad.save')" :save="save" /></QCard></QSection>

      <QConfirmDialog v-model:open="archiving" :require-reason="false" :title="t('acad.archiveAsk')" :message="t('acad.archiveNote')" :confirm-label="t('acad.archive')" :loading="busy" @confirm="setState('archived')" />
      <QConfirmDialog :open="!!removing" :require-reason="false" :title="t('acad.removeAsk')" :message="t('acad.removeNote')" :confirm-label="t('acad.remove')" :loading="busy" @update:open="removing = null" @confirm="remove" />
    </div>
  </QContainer>
</template>

<style scoped>
.p-tc { gap: var(--space-6); }
.p-tc-list { margin: 0; padding: 0; list-style: none; }
.p-tc-list li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); padding: var(--space-3) var(--space-5); }
.p-tc-list li + li { border-block-start: 1px solid var(--line); }
.p-tc-s { display: flex; flex: 1 1 200px; flex-direction: column; min-inline-size: 0; overflow-wrap: anywhere; }
.p-tc-video { flex: 1 0 100%; }
.p-tc-muted { color: var(--ink-muted); font-size: var(--text-sm); }
.p-tc-none { margin: 0; padding: var(--space-5); color: var(--ink-muted); }
.p-tc-form { margin-block-start: var(--space-4); }
.p-tc-h { margin: 0; font-size: var(--text-md); }
</style>
