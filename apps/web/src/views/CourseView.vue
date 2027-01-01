<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { QAlert, QBadge, QButton, QCard, QConfirmDialog, QContainer, QDataState, QIcon, QPageHeader, QSection, fa, formatJalali, useToast } from '@esp/ui';
import { academy } from '../api/academy';
import { errorText, toClientError } from '../errors';
import { t } from '../i18n';
import { session } from '../session';
import { useDataState } from '../useDataState';
import { useLoad } from '../useLoad';

/** Public course page with one enrollment action. The server enforces capacity and state; this only mirrors them. */
const route = useRoute();
const id = computed(() => String(route.params['id']));
const { data: course, loading, error, load } = useLoad(() => academy.course(id.value));
watch(id, () => { course.value = null; void load(); });
const ds = useDataState({ loading: computed(() => loading.value && !course.value), error });
const { push } = useToast();

const busy = ref(false);
const failure = ref('');
const asking = ref(false);
const full = computed(() => !!course.value && course.value.capacity !== null && course.value.enrolledCount >= course.value.capacity);
const own = computed(() => !!session.me && session.me.principal.id === course.value?.teacher.id);

async function act(fn: () => Promise<unknown>, done?: string) {
  if (busy.value) return;
  busy.value = true;
  failure.value = '';
  try {
    await fn();
    if (done) push({ tone: 'success', message: done, duration: 4000 });
  } catch (e) {
    const err = toClientError(e);
    failure.value = (err.details as { reason?: string } | undefined)?.reason === 'full' ? t('acad.full') : errorText(err.code);
  } finally {
    asking.value = false;
    busy.value = false;
  }
  if (course.value) await load(); // the seat count may have changed even when the action failed
}
const enroll = () => act(() => academy.enroll(id.value), t('acad.enrolledToast'));
const withdraw = () => act(() => academy.withdraw(id.value));
</script>

<template>
  <QContainer>
    <QDataState v-if="!course" page v-bind="ds.props.value" skeleton="rows" @retry="load" />
    <div v-else class="k-stack p-course">
      <QPageHeader :title="course.title" :breadcrumb="[{ label: t('acad.title'), href: '/academy' }, { label: course.title }]" :status="{ label: t(`acad.mode.${course.mode}`) }" :description="t('acad.teacher', { name: course.teacher.nickname ?? '—' })">
        <template v-if="course.canManage" #actions><QButton variant="secondary" icon="edit" :href="`/teach/${encodeURIComponent(course.id)}`">{{ t('acad.manage') }}</QButton></template>
      </QPageHeader>
      <QAlert v-if="failure" tone="danger">{{ failure }}</QAlert>

      <div class="k-split">
        <div class="k-stack p-course">
          <img v-if="course.coverUrl" class="p-course-cover" :src="course.coverUrl" alt="" />
          <QSection id="about" small :title="t('acad.about')"><p class="p-course-text" dir="auto">{{ course.description }}</p></QSection>
          <QSection id="sessions" small :title="t('acad.sessions')">
            <QCard padding="none">
              <p v-if="!course.sessions.length" class="p-course-none">{{ t('acad.noSessions') }}</p>
              <ol v-else class="p-course-list">
                <li v-for="(s, i) in course.sessions" :key="s.id">
                  <span class="p-course-n">{{ fa(i + 1) }}</span>
                  <span class="p-course-s">
                    <strong><RouterLink v-if="(s.kind === 'live' || s.videoState === 'ready') && (course.enrolled || course.canManage)" :to="`/academy/sessions/${encodeURIComponent(s.id)}`"><bdi>{{ s.title }}</bdi></RouterLink><bdi v-else>{{ s.title }}</bdi></strong>
                    <span v-if="s.description" class="p-course-muted" dir="auto">{{ s.description }}</span>
                    <span v-if="s.startsAt" class="p-course-muted">{{ formatJalali(s.startsAt, 'datetime') }}</span>
                  </span>
                  <QBadge :tone="s.kind === 'live' ? 'red' : 'info'">{{ s.liveState === 'live' ? t('acad.l.now') : t(`acad.kind.${s.kind}`) }}</QBadge>
                </li>
              </ol>
            </QCard>
          </QSection>
        </div>

        <QCard class="p-course-join">
          <div class="k-stack">
            <strong class="p-course-free">{{ t('acad.free') }}</strong>
            <p class="p-course-muted">{{ course.capacity === null ? t('acad.students', { n: fa(course.enrolledCount) }) : t('acad.seats', { n: fa(Math.max(0, course.capacity - course.enrolledCount)) }) }}</p>
            <template v-if="course.enrolled">
              <p class="p-course-in"><QIcon name="check-circle" :size="18" /> {{ t('acad.enrolled') }}</p>
              <QButton variant="ghost" :disabled="busy" @click="asking = true">{{ t('acad.withdraw') }}</QButton>
            </template>
            <template v-else-if="!own && course.state === 'published'">
              <QButton v-if="full" variant="secondary" size="lg" block disabled>{{ t('acad.full') }}</QButton>
              <QButton v-else-if="!session.me" variant="primary" size="lg" block :href="`/login?redirect=${encodeURIComponent(route.fullPath)}`">{{ t('acad.signIn') }}</QButton>
              <QButton v-else variant="primary" size="lg" block :loading="busy" @click="enroll">{{ t('acad.enroll') }}</QButton>
            </template>
          </div>
        </QCard>
      </div>
      <QConfirmDialog v-model:open="asking" :require-reason="false" :title="t('acad.withdrawAsk')" :message="t('acad.withdrawNote')" :confirm-label="t('acad.withdraw')" :loading="busy" @confirm="withdraw" />
    </div>
  </QContainer>
</template>

<style scoped>
.p-course { gap: var(--space-6); }
.p-course-cover { inline-size: 100%; aspect-ratio: 16 / 9; object-fit: cover; border-radius: var(--radius-md); }
.p-course-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 2; }
.p-course-list { margin: 0; padding: 0; list-style: none; }
.p-course-list li { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: var(--space-4); padding: var(--space-4) var(--space-5); }
.p-course-list li + li { border-block-start: 1px solid var(--line); }
.p-course-n { color: var(--ink-subtle); font-weight: 700; }
.p-course-s { display: flex; flex-direction: column; gap: var(--space-1); overflow-wrap: anywhere; }
.p-course-none { margin: 0; padding: var(--space-5); color: var(--ink-muted); }
.p-course-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-sm); }
.p-course-free { font-size: var(--text-xl); }
.p-course-in { display: flex; align-items: center; gap: var(--space-2); margin: 0; }
@media (max-width: 960px) { .p-course-join { order: -1; } }
</style>
