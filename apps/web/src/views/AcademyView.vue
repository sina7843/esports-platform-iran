<script setup lang="ts">
import { computed } from 'vue';
import { QContainer, QDataState, QPageHeader } from '@esp/ui';
import { academy } from '../api/academy';
import CourseGrid from '../components/CourseGrid.vue';
import { t } from '../i18n';
import { useDataState } from '../useDataState';
import { useLoad } from '../useLoad';

const { data, loading, error, load } = useLoad(() => academy.courses());
const ds = useDataState({ loading: computed(() => loading.value && !data.value), error, empty: () => !data.value?.items.length });
</script>

<template>
  <QContainer>
    <div class="k-stack p-academy">
      <QPageHeader :title="t('acad.title')" :description="t('acad.lead')" :breadcrumb="[{ label: t('shell.home'), href: '/' }, { label: t('acad.title') }]" />
      <QDataState v-if="ds.state.value !== 'content'" v-bind="ds.props.value" skeleton="cards" icon="play" :empty-title="t('acad.empty')" @retry="load" />
      <CourseGrid v-else :courses="data!.items" base="/academy" />
    </div>
  </QContainer>
</template>

<style scoped>
.p-academy { gap: var(--space-6); }
</style>
