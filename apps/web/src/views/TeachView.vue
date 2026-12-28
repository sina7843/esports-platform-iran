<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { QCard, QContainer, QDataState, QEmptyState, QPageHeader, QSection } from '@esp/ui';
import { academy, type CourseBody } from '../api/academy';
import CourseForm from '../components/CourseForm.vue';
import CourseGrid from '../components/CourseGrid.vue';
import { t } from '../i18n';
import { can } from '../session';
import { useDataState } from '../useDataState';
import { useLoad } from '../useLoad';

const router = useRouter();
const { data, loading, error, load } = useLoad(() => academy.teaching());
const ds = useDataState({ loading: computed(() => loading.value && !data.value), error });
async function create(body: CourseBody) {
  const c = await academy.create(body);
  await router.push(`/teach/${encodeURIComponent(c.id)}`);
}
</script>

<template>
  <QContainer>
    <div class="k-stack p-teach">
      <QPageHeader compact :title="t('acad.teach')" :description="t('acad.teachLead')" />
      <QDataState v-if="ds.state.value !== 'content'" v-bind="ds.props.value" skeleton="cards" @retry="load" />
      <template v-else>
        <QEmptyState v-if="!data?.items.length" compact icon="play" :title="t('acad.teachEmpty')" />
        <CourseGrid v-else :courses="data.items" base="/teach" show-state />
        <QSection v-if="can('course.teach')" id="new" small :title="t('acad.new')"><QCard><CourseForm :submit-label="t('acad.create')" :save="create" /></QCard></QSection>
      </template>
    </div>
  </QContainer>
</template>

<style scoped>
.p-teach { gap: var(--space-6); }
</style>
