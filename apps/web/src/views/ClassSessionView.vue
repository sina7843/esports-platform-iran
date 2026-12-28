<script setup lang="ts">
import { computed, watch } from 'vue';
import { useRoute } from 'vue-router';
import { QAlert, QButton, QCard, QContainer, QDataState, QPageHeader, formatJalali } from '@esp/ui';
import { academy } from '../api/academy';
import { t } from '../i18n';
import { useDataState } from '../useDataState';
import { useLoad } from '../useLoad';

/** One session for its students and teacher. The provider's own player runs in a frame. */
const route = useRoute();
const id = computed(() => String(route.params['id']));
const { data: s, loading, error, load } = useLoad(() => academy.session(id.value));
watch(id, () => { s.value = null; void load(); });
const ds = useDataState({ loading: computed(() => loading.value && !s.value), error });
/** The server names the course when the only thing missing is enrollment. */
const courseId = computed(() => (error.value?.code === 'FORBIDDEN' ? (error.value.details as { courseId?: string } | undefined)?.courseId : undefined));
const waiting = computed(() => {
  const v = s.value?.video;
  if (!v) return s.value?.kind === 'live' ? t('acad.s.liveLater') : t('acad.s.noVideo');
  return v.state === 'ready' ? t('acad.s.noPlayer') : t('acad.s.notReady');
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
    <QDataState v-else-if="!s" v-bind="ds.props.value" skeleton="rows" @retry="load" />
    <div v-else class="k-stack p-cs">
      <QPageHeader compact :title="s.title" :breadcrumb="[{ label: t('acad.title'), href: '/academy' }, { label: s.course.title, href: `/academy/${encodeURIComponent(s.course.id)}` }, { label: s.title }]">
        <template v-if="s.canManage" #actions><QButton variant="secondary" icon="edit" :href="`/teach/${encodeURIComponent(s.course.id)}`">{{ t('acad.manage') }}</QButton></template>
      </QPageHeader>
      <QAlert v-if="s.simulated" tone="warning">{{ t('acad.s.simulated') }}</QAlert>
      <iframe v-if="s.video?.playerUrl" class="p-cs-player" :src="s.video.playerUrl" :title="s.title" allow="fullscreen; autoplay" allowfullscreen referrerpolicy="origin" />
      <div v-else class="p-cs-player p-cs-empty"><p>{{ waiting }}</p></div>
      <p v-if="s.startsAt" class="p-cs-muted">{{ formatJalali(s.startsAt, 'datetime') }}</p>
      <p v-if="s.description" class="p-cs-text" dir="auto">{{ s.description }}</p>
    </div>
  </QContainer>
</template>

<style scoped>
.p-cs { gap: var(--space-5); }
.p-cs-player { inline-size: 100%; aspect-ratio: 16 / 9; border: 0; border-radius: var(--radius-md); background: #000; }
.p-cs-empty { display: grid; place-items: center; padding: var(--space-5); color: #fff; text-align: center; }
.p-cs-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 2; }
.p-cs-muted { margin: 0; color: var(--ink-muted); font-size: 14px; }
</style>
