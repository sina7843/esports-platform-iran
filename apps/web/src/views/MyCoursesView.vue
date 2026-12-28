<script setup lang="ts">
import { computed } from 'vue';
import { QButton, QContainer, QDataState, QEmptyState, QPageHeader } from '@esp/ui';
import { academy } from '../api/academy';
import CourseGrid from '../components/CourseGrid.vue';
import { t } from '../i18n';
import { useDataState } from '../useDataState';
import { useLoad } from '../useLoad';

const { data, loading, error, load } = useLoad(() => academy.mine());
const ds = useDataState({ loading: computed(() => loading.value && !data.value), error });
</script>

<template>
  <QContainer>
    <div class="k-stack p-mycourses">
      <QPageHeader compact :title="t('acad.mine')" :description="t('acad.mineLead')" />
      <QDataState v-if="ds.state.value !== 'content'" v-bind="ds.props.value" skeleton="cards" @retry="load" />
      <QEmptyState v-else-if="!data?.items.length" icon="play" :title="t('acad.mineEmpty')">
        <template #action><QButton variant="secondary" href="/academy">{{ t('acad.browse') }}</QButton></template>
      </QEmptyState>
      <CourseGrid v-else :courses="data.items" base="/academy" />
    </div>
  </QContainer>
</template>

<style scoped>
.p-mycourses { gap: var(--space-6); }
</style>
