<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { QAlert, QBadge, QButton, QCard, QContainer, QDataState, QPageHeader, formatJalali } from '@esp/ui';
import { academy } from '../api/academy';
import ClassChat from '../components/ClassChat.vue';
import ClassControls from '../components/ClassControls.vue';
import { t } from '../i18n';
import { watchChannels } from '../live';
import { session } from '../session';
import { useDataState } from '../useDataState';
import { useLoad } from '../useLoad';

/** One session for its students and teacher: a video, or a live class with chat. The provider's own player runs in a frame. */
const route = useRoute();
const id = computed(() => String(route.params['id']));
const { data: s, loading, error, load } = useLoad(() => academy.session(id.value));
watch(id, () => { s.value = null; void load(); follow(); });
const ds = useDataState({ loading: computed(() => loading.value && !s.value), error });
/** The server names the course when the only thing missing is enrollment. */
const courseId = computed(() => (error.value?.code === 'FORBIDDEN' ? (error.value.details as { courseId?: string } | undefined)?.courseId : undefined));

// starts before the first load, so nothing is missed between the load and the first poll
const chat = ref<InstanceType<typeof ClassChat> | null>(null);
let stop = () => {};
function follow() {
  stop();
  stop = watchChannels([`chat:cls:${id.value}`], (events) => {
    void chat.value?.refresh();
    if (events.some((e) => e.type === 'class.changed')) void load();
  });
}
follow();
watch([s, error], () => { if (s.value ? !s.value.live : error.value) stop(); }); // a plain video or a closed page has nothing to follow
const teaches = computed(() => !!s.value && session.me?.principal.id === s.value.course.teacherId);
// events go to the teacher and the students only; an admin looking in asks from time to time
const adminTimer = setInterval(() => {
  if (!s.value?.live || !s.value.canManage || teaches.value || document.visibilityState === 'hidden') return;
  void load();
  void chat.value?.refresh();
}, 10_000);
onUnmounted(() => { stop(); clearInterval(adminTimer); });
const live = computed(() => s.value?.live?.state === 'live');
const playerUrl = computed(() => (live.value ? s.value?.live?.playerUrl : s.value?.video?.playerUrl));
const waiting = computed(() => {
  if (live.value) return t('acad.s.liveNoPlayer');
  if (s.value?.live && s.value.live.state !== 'ended') return t('acad.s.liveSoon');
  const v = s.value?.video;
  if (v) return v.state === 'ready' ? t('acad.s.noPlayer') : t('acad.s.notReady');
  if (!s.value?.live) return t('acad.s.noVideo');
  return s.value.course.mode === 'hybrid' ? t('acad.s.recordingLater') : t('acad.s.liveOver');
});
</script>

<template>
  <QContainer>
    <QCard v-if="!s && courseId" class="p-cs-join">
      <div class="k-stack">
        <p class="p-cs-text">{{ t('acad.s.enrollFirst') }}</p>
        <div><QButton variant="primary" :href="`/academy/${encodeURIComponent(courseId)}`">{{ t('acad.open') }}</QButton></div>
      </div>
    </QCard>
    <QDataState v-else-if="!s" v-bind="ds.props.value" skeleton="rows" @retry="load().then(follow)" />
    <div v-else class="k-stack p-cs">
      <QPageHeader compact :title="s.title" :breadcrumb="[{ label: t('acad.title'), href: '/academy' }, { label: s.course.title, href: `/academy/${encodeURIComponent(s.course.id)}` }, { label: s.title }]">
        <template v-if="s.canManage" #actions><QButton variant="secondary" icon="edit" :href="`/teach/${encodeURIComponent(s.course.id)}`">{{ t('acad.manage') }}</QButton></template>
      </QPageHeader>
      <QAlert v-if="s.simulated" tone="warning">{{ t('acad.s.simulated') }}</QAlert>
      <ClassControls v-if="s.canManage && s.live" :key="s.id" :session="s" :teaches="teaches" @changed="load" />
      <div :class="{ 'p-cs-class': s.live }">
        <div class="k-stack p-cs-main">
          <iframe v-if="playerUrl" class="p-cs-player" :src="playerUrl" :title="s.title" allow="fullscreen; autoplay" allowfullscreen referrerpolicy="origin" />
          <div v-else class="p-cs-player p-cs-empty"><p role="status">{{ waiting }}</p></div>
          <div v-if="s.startsAt" class="k-row p-cs-muted"><QBadge v-if="live" tone="red">{{ t('acad.l.now') }}</QBadge>{{ formatJalali(s.startsAt, 'datetime') }}</div>
          <p v-if="s.description" class="p-cs-text" dir="auto">{{ s.description }}</p>
        </div>
        <ClassChat v-if="s.live" :key="s.id" ref="chat" :session="s" @changed="load" />
      </div>
    </div>
  </QContainer>
</template>

<style scoped>
.p-cs { gap: var(--space-5); }
.p-cs-main { min-inline-size: 0; }
.p-cs-class { display: grid; grid-template-columns: minmax(0, 1fr); align-items: start; gap: var(--space-5); }
@media (min-width: 961px) { .p-cs-class { grid-template-columns: var(--col-8) minmax(0, 1fr); } }
.p-cs-player { inline-size: 100%; aspect-ratio: 16 / 9; border: 0; border-radius: var(--radius-md); background: #000; }
.p-cs-empty { display: grid; place-items: center; padding: var(--space-5); color: #fff; text-align: center; }
.p-cs-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 2; }
.p-cs-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-sm); }
</style>
