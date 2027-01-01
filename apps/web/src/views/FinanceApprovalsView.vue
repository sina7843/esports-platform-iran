<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Approval } from '@esp/contracts';
import { QButton, QContainer, QDataState, QDataTable, QDecisionBox, QPageHeader, QStatusBadge, formatJalali, useToast, type QDataTableColumn } from '@esp/ui';
import { api, type ApiClientError } from '../api/client';
import { toClientError } from '../errors';
import { t } from '../i18n';
import { useDataState } from '../useDataState';
import { labelOf } from '../names';
import { useLoad } from '../useLoad';
import NameOf from '../components/NameOf.vue';

/** Spec docs/redesign/03-specs/finance-approvals.md — FIN separation of duties: a second person decides, always with a reason. */
const { push } = useToast();
const { data, loading, error, load } = useLoad(() => api.myApprovals());
const ds = useDataState({ loading: computed(() => loading.value && !data.value), error, empty: () => !!data.value && !data.value.items.length });
const selected = ref<Approval | null>(null);
const busy = ref(false);
const failure = ref<ApiClientError | null>(null);
async function decide(decision: 'approve' | 'reject', reason: string) {
  const r = reason.trim();
  if (busy.value || !selected.value || !r || r.length > 1000) return; // contract: reason 1..1000; no double submits
  busy.value = true;
  failure.value = null;
  try {
    await api.decideApproval(selected.value.id, decision, r, selected.value.version);
    push({ tone: 'success', message: t('fin.decided'), duration: 4000 });
    selected.value = null;
    await load();
  } catch (e) {
    failure.value = toClientError(e); // SEPARATION_OF_DUTIES / VERSION_CONFLICT are shown as localized text
  } finally {
    busy.value = false;
  }
}
// the approval is bound to these values, so the approver must see them before deciding
const facts = (a: Approval) => Object.entries(a.payload).map(([label, v]) => ({ label: factLabel(label), value: typeof v === 'object' ? JSON.stringify(v) : labelOf(String(v)) }));
const factLabel = (k: string) => (k === 'reason' ? t('evm.reason') : k === 'amountRial' ? t('evm.amountRial') : k);
const cols = computed<QDataTableColumn<Approval>[]>(() => [
  { key: 'action', header: t('fin.action') }, { key: 'scope', header: t('apr.where') }, { key: 'state', header: t('fin.state') },
  { key: 'requestedBy', header: t('fin.requestedBy') }, { key: 'requestedAt', header: t('fin.requestedAt') },
]);
</script>

<template>
  <QContainer>
    <div class="k-stack p-appr">
      <QPageHeader compact :title="t('fin.approvals.title')" :description="t('fin.sodHint')" />
      <div class="p-appr-grid">
        <QDataState v-if="ds.state.value !== 'content' || !data" v-bind="ds.props.value" skeleton="rows" icon="check" @retry="load" />
        <QDataTable v-else :caption="t('fin.approvals.title')" caption-hidden row-key="id" row-header="action" :columns="cols" :rows="data.items">
          <template #cell-action="{ row }">{{ t(`apr.${row.action}`) }}</template>
          <template #cell-scope="{ row }"><template v-if="row.scope.type === 'site'">{{ t('name.system') }}</template><NameOf v-else :id="row.scope.id" /></template>
          <template #cell-state="{ row }"><QStatusBadge machine="approval" :state="row.state" /></template>
          <template #cell-requestedBy="{ row }"><NameOf :id="row.requestedBy" /></template>
          <template #cell-requestedAt="{ row }">{{ formatJalali(row.requestedAt) }}</template>
          <template #row-actions="{ row }"><QButton v-if="row.canDecide" variant="secondary" size="sm" @click="selected = row">{{ t('fin.decide') }}</QButton></template>
        </QDataTable>
        <QDecisionBox
          v-if="selected" :title="t('fin.decide')" :action="t(`apr.${selected.action}`)" :requested-by="labelOf(selected.requestedBy)" :requested-at="formatJalali(selected.requestedAt)" :facts="facts(selected)"
          state="pending" :busy="busy" :note="failure?.message"
          @approve="(r) => decide('approve', r)" @reject="(r) => decide('reject', r)" @cancel="selected = null"
        />
      </div>
    </div>
  </QContainer>
</template>

<style scoped>
.p-appr { gap: var(--space-6); }
.p-appr-grid { display: grid; grid-template-columns: var(--col-7) minmax(0, 1fr); gap: var(--grid-gutter); align-items: start; }
@media (max-width: 1200px) { .p-appr-grid { grid-template-columns: minmax(0, 1fr); } }
</style>
