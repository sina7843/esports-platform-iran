<script setup lang="ts">
import { computed, ref } from 'vue';
import { QAlert, QBadge, QButton, QCard, QContainer, QDataState, QDataTable, QEmptyState, QPageHeader, QSection, QStatusBadge, QTextField, formatJalali, type QDataTableColumn } from '@esp/ui';
import type { ApiClientError } from '../api/client';
import { esp05 as esp05Api, type CaseView } from '../api/esp05';
import { toClientError } from '../errors';
import { can } from '../session';
import { num, t } from '../i18n';
import { useDataState } from '../useDataState';
import { useLoad } from '../useLoad';
import { clean, textError } from '../validators';
import MySanctions from '../components/MySanctions.vue';
import NameOf from '../components/NameOf.vue';
import ScopeSelect from '../components/ScopeSelect.vue';

/** REF-001..006 referee desk: my assigned/party cases, an event's case queue and the integrity report queue. */
const esp05: typeof esp05Api = esp05Api;
const { data: mine, loading, error, load } = useLoad(async () => (await esp05.myCases()).items);
const eventId = ref('');
const queue = ref<CaseView[] | null>(null);
const reports = ref<Array<Record<string, unknown>> | null>(null);
const failure = ref<ApiClientError | null>(null);
const note = ref<Record<string, string>>({});
// client-side mirror of the API limits: event id 1–64, integrity step note 3–2000 (empty note falls back to the action name)
const tried = ref(false);
const busy = ref(false);
const eventErr = computed(() => (tried.value ? textError(eventId.value, 1, 64) : undefined));
const noteErr = (id: string) => (note.value[id]?.trim() ? textError(note.value[id], 3, 2000) : undefined);
// closing needs a documented outcome of >= 5 characters (IntegrityService.step); the note doubles as that outcome
const closeErr = ref<Record<string, string>>({});
/** IntegrityService.step transitions: only the step the report's state allows is offered */
const STEPS_FROM: Record<string, string[]> = { received: ['triage', 'close'], triaged: ['investigate', 'close'], investigating: ['close'], referred: ['close'] };
async function loadEvent() {
  tried.value = true;
  if (busy.value || textError(eventId.value, 1, 64)) return;
  busy.value = true;
  failure.value = null;
  try {
    const ev = clean(eventId.value);
    queue.value = (await esp05.eventCases(ev)).items;
    reports.value = (await esp05.integrityQueue(ev).catch(() => ({ items: [] }))).items;
  } catch (e) {
    failure.value = toClientError(e);
    queue.value = null;
  } finally {
    busy.value = false;
  }
}
async function step(id: string, action: string) {
  const text = note.value[id]?.trim() ?? '';
  closeErr.value = { ...closeErr.value, [id]: action === 'close' && text.length < 5 ? t('fv.minLen', { n: num(5) }) : '' };
  if (busy.value || noteErr(id) || closeErr.value[id]) return;
  busy.value = true;
  failure.value = null;
  try {
    await esp05.integrityStep(id, { action, note: text || action, ...(action === 'close' ? { outcome: text } : {}) });
    note.value = { ...note.value, [id]: '' };
    busy.value = false;
    await loadEvent();
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}
/** the same page serves a player (/cases: own cases and sanctions) and an official (also an event's queue) */
const official = computed(() => can('event.evidence.read'));
const ds = useDataState({ loading: computed(() => loading.value && !mine.value), error, empty: () => !!mine.value && !mine.value.length });
const cols = computed<QDataTableColumn<CaseView>[]>(() => [
  { key: 'category', header: t('case.category') }, { key: 'assignee', header: t('case.assignee') },
  { key: 'state', header: t('case.state') }, { key: 'filed', header: t('case.filed') },
]);
const filed = (c: CaseView) => (c as unknown as { createdAt: string }).createdAt;
</script>

<template>
  <QContainer>
    <div class="k-stack p-ref">
      <QPageHeader compact :title="official ? t('nav.referee') : t('ref.myCases')" :description="official ? t('ref.lead') : t('ms.pageLead')" />
      <QAlert v-if="failure" tone="danger">{{ failure.message }}</QAlert>
      <QSection id="mine" small :title="t('ref.myCases')">
        <QDataState v-if="ds.state.value !== 'content' || !mine" v-bind="ds.props.value" skeleton="rows" icon="gavel" :empty-title="t('ref.noCases')" @retry="load" />
        <QCard v-else padding="none">
          <ul class="p-ref-list">
            <li v-for="c in mine" :key="c._id" class="p-ref-row">
              <RouterLink :to="`/cases/${c._id}`" class="p-ref-link"><strong>{{ t(`case.cat.${c.category}` as never) }}</strong><span dir="auto">{{ c.claim.slice(0, 120) }}</span></RouterLink>
              <span class="k-row"><QBadge tone="neutral">{{ c.role === 'official' ? t('case.roleOfficial') : t('case.roleParty') }}</QBadge><QStatusBadge :state="c.state" machine="dispute" /></span>
            </li>
          </ul>
        </QCard>
      </QSection>

      <MySanctions />

      <QSection v-if="official" id="queue" small :title="t('ref.eventQueue')">
        <QCard>
          <div class="k-stack">
            <form class="p-ref-form" novalidate @submit.prevent="loadEvent">
              <ScopeSelect id="ref-ev" type="event" permission="event.evidence.read" v-model="eventId" :label="t('ref.eventId')" :error="eventErr" />
              <QButton type="submit" variant="secondary" :loading="busy">{{ t('ref.load') }}</QButton>
            </form>
            <QEmptyState v-if="queue && !queue.length" compact icon="gavel" :title="t('ref.noCases')" />
            <QDataTable v-if="queue && queue.length" :caption="t('ref.eventQueue')" caption-hidden row-key="_id" row-header="category" :columns="cols" :rows="queue">
              <template #cell-category="{ row }"><RouterLink :to="`/cases/${row._id}`">{{ t(`case.cat.${row.category}` as never) }}</RouterLink></template>
              <template #cell-assignee="{ row }"><NameOf :id="row.assignee" /></template>
              <template #cell-state="{ row }"><QStatusBadge :state="row.state" machine="dispute" /></template>
              <template #cell-filed="{ row }">{{ formatJalali(filed(row)) }}</template>
            </QDataTable>
          </div>
        </QCard>
      </QSection>

      <QSection v-if="reports && reports.length" id="integrity" small :title="t('ref.integrity')">
        <div class="k-stack">
          <QCard v-for="r in reports" :key="String(r['_id'])">
            <div class="k-stack">
              <div class="p-ref-head"><strong>{{ t(`intg.cat.${String(r['category'])}` as never) }}</strong><QStatusBadge :state="String(r['state'])" /></div>
              <p class="p-ref-muted" dir="auto">{{ r['description'] }}</p>
              <div class="p-ref-form">
                <QTextField :id="`n-${String(r['_id'])}`" v-model="note[String(r['_id'])]" :label="t('ref.note')" :max-length="2000" :error="noteErr(String(r['_id'])) || closeErr[String(r['_id'])] || undefined" />
                <span class="k-row"><QButton v-for="a in STEPS_FROM[String(r['state'])] ?? []" :key="a" size="sm" variant="secondary" :disabled="busy" @click="step(String(r['_id']), a)">{{ t(`intg.step.${a}` as never) }}</QButton></span>
              </div>
            </div>
          </QCard>
        </div>
      </QSection>
    </div>
  </QContainer>
</template>

<style scoped>
.p-ref { gap: var(--space-7); }
.p-ref-list { margin: 0; padding: 0; list-style: none; }
.p-ref-row { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); padding: var(--space-4) var(--space-5); border-block-end: 1px solid var(--line); }
.p-ref-link { display: flex; flex-direction: column; gap: 2px; color: var(--ink); text-decoration: none; min-width: 0; }
.p-ref-link span { color: var(--ink-muted); font-size: var(--text-caption); }
.p-ref-form { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--space-3); align-items: end; }
.p-ref-head { display: flex; justify-content: space-between; align-items: center; gap: var(--space-3); }
.p-ref-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-sm); }
@media (max-width: 640px) { .p-ref-form { grid-template-columns: minmax(0, 1fr); } }
</style>
