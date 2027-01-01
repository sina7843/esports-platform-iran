<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { QAlert, QButton, QCard, QCode, QContainer, QDataState, QDataTable, QDateField, QDrawer, QEmptyState, QMoney, QPageHeader, QSelect, QStatTile, QStatusBadge, QTabs, QTextField, fa, formatJalali, num, toman, useToast, type QDataTableColumn } from '@esp/ui';
import type { ApiClientError } from '../api/client';
import { esp03 } from '../api/esp03';
import { toClientError } from '../errors';
import { stateLabel, t } from '../i18n';
import { useLoad } from '../useLoad';
import { clean, cleanOrNull, compact, intError, textError, toInstant, toInt } from '../validators';
import ApprovalSelect from '../components/ApprovalSelect.vue';
import ScopeSelect from '../components/ScopeSelect.vue';
import UploadField from '../components/UploadField.vue';
/** template alias (vue-tsc mis-types direct use of this import inside template arrow functions) */
const call: typeof esp03 = esp03;

/**
 * FIN-004..012: reconciliation queue (money without a disposition stays visible here), refunds, manual payments,
 * prices, discounts, settlements, prize payouts and the accounting export. Finance authority never grants refereeing.
 */
type Obj = Record<string, unknown>;
const { data: q, error, load } = useLoad(() => esp03.reconciliation());
const failure = ref<ApiClientError | null>(null);
const notice = ref('');
const acting = ref(false);
async function act(fn: () => Promise<unknown>, msg = '✓') {
  if (acting.value) return; // no double submits
  acting.value = true;
  failure.value = null;
  notice.value = '';
  try {
    const r = await fn();
    notice.value = typeof r === 'string' ? r : msg;
    await load();
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    acting.value = false;
  }
}
const key = () => (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

const refund = reactive({ paymentId: '', amountRial: '', reason: 'manual', approvalId: '', evidenceFileId: '', idempotencyKey: key() });
// client-side mirror of the finance contracts (FIN-004..012): ids ≤ 64, rial amounts whole numbers, codes/keys in the API's format
const tried = reactive({ refund: false, manual: false, price: false, disc: false, settle: false, ledger: false });
const payoutTried = ref<'' | 'start' | 'paid'>('');
const ID_MAX = 64;
const idErr = (v: string, optional = false) => textError(v, optional ? 0 : 1, ID_MAX);
const refundErrs = computed(() => (tried.refund ? compact({ paymentId: idErr(refund.paymentId), amountRial: intError(refund.amountRial, 1), approvalId: idErr(refund.approvalId, true), evidenceFileId: idErr(refund.evidenceFileId, true) }) : {}));
function submitRefund() {
  tried.refund = true;
  if (Object.keys(refundErrs.value).length) return undefined;
  return act(async () => {
    const r = await esp03.refund(clean(refund.paymentId), { amountRial: toInt(refund.amountRial, 1), reason: refund.reason, idempotencyKey: refund.idempotencyKey, approvalId: cleanOrNull(refund.approvalId), evidenceFileId: cleanOrNull(refund.evidenceFileId) });
    refund.idempotencyKey = key(); // a new request needs a new key; resubmitting the same form is idempotent
    refundOpen.value = false;
    tried.refund = false;
    return `${t('fin.refundState')}: ${String(r.state)}`;
  });
}
/** Each of these needs someone else's approval of exactly this payload (FIN-004/006/008); asking selects it, so it is used once it is decided. */
const why = ref('');
async function ask(action: string, scope: { type: string; id: string }, payload: Obj, into: { approvalId: string }) {
  await toast(async () => { into.approvalId = (await esp03.requestApproval(action, scope, payload, why.value.trim())).id; why.value = ''; }, t('evm.approvalRequested'));
}
const SITE = { type: 'site', id: 'site' };
const whyOk = computed(() => clean(why.value).length >= 5);
const askRefund = () => ask('finance.refund.large', SITE, { paymentId: clean(refund.paymentId), amountRial: toInt(refund.amountRial, 1) }, refund);
const askSettle = () => ask('finance.payout', SITE, { organizationId: bal.orgId, amountRial: toInt(bal.amountRial, 1) }, bal);
const askPrize = () => (prize.value ? ask('finance.payout', { type: 'event', id: payout.eventId }, { prizeId: payout.prizeId, amountRial: Number(prize.value.amountRial) }, payout) : undefined);
async function askManual() {
  let due = 0; // the approval covers the amount due, which only the order knows
  await act(async () => { due = (await call.order(clean(manual.orderId))).totalRial; }, '');
  if (failure.value) return report();
  return ask('finance.manual_payment', SITE, { orderId: clean(manual.orderId), amountRial: due }, manual);
}
const manual = reactive({ orderId: '', evidenceFileId: '', approvalId: '', note: '' });
const price = reactive({ productKey: 'subscription:player_pro', kind: 'subscription', amountRial: '0', feeBps: '0', effectiveFrom: null as string | null });
const history = ref<Obj[]>([]);
const disc = reactive({ code: '', kind: 'percent', value: '10', appliesTo: 'entry', maxUses: '100', validTo: null as string | null });
const bal = reactive({ orgId: '', payable: null as number | null, amountRial: '0', approvalId: '', evidenceFileId: '', idempotencyKey: key() });
const payout = reactive({ eventId: '', prizeId: '', approvalId: '', providerRef: '', evidenceFileId: '' });
const prizes = useLoad(async () => (payout.eventId ? (await call.prizes(payout.eventId)).items : []));
watch(() => payout.eventId, () => { payout.prizeId = payout.approvalId = ''; void prizes.load(); });
const results = useLoad(async () => (payout.eventId ? (await call.finalResults(payout.eventId)).items : []));
const resultId = ref('');
watch(() => payout.eventId, () => { resultId.value = ''; void results.load(); });
const resultOptions = computed(() => (results.data.value ?? []).map((x) => ({ value: x.targetId, label: `${x.targetType === 'standing' ? t('fin.standing') : t('case.match')}: ${x.label}` })));
function release() {
  const r = results.data.value?.find((x) => x.targetId === resultId.value);
  if (!r) return undefined;
  return toast(() => call.prizeRelease(payout.prizeId, r.targetId, r.version, Number(prize.value?.version)).then(() => prizes.load()));
}
const prize = computed(() => (prizes.data.value ?? []).find((x) => x._id === payout.prizeId));
const prizeOptions = computed(() => (prizes.data.value ?? []).map((x) => ({ value: String(x._id), label: `${String(x.title)} — ${toman(Number(x.amountRial))} · ${stateLabel(String(x.state))}` })));
const ledger = reactive({ from: null as string | null, to: null as string | null, account: '' });
function ledgerHref() {
  const qs = new URLSearchParams();
  if (ledger.from) qs.set('from', toInstant(ledger.from) ?? '');
  if (ledger.to) qs.set('to', toInstant(ledger.to) ?? '');
  if (clean(ledger.account)) qs.set('account', clean(ledger.account));
  return `${esp03.ledgerCsvUrl()}${qs.size ? `?${qs}` : ''}`;
}
const KEY_RE = /^[a-z_]+:[A-Za-z0-9_-]+$/;
const productKeyErr = () => { const k = clean(price.productKey); return !k ? t('fv.required') : k.length > 80 ? t('fv.maxLen', { n: num(80) }) : KEY_RE.test(k) ? undefined : t('fv.format'); };
const futureErr = (v: string | null) => (v && toInstant(v) == null ? t('fv.date') : undefined);
const priceErrs = computed(() => (tried.price ? compact({ productKey: productKeyErr(), amountRial: intError(price.amountRial, 0), feeBps: intError(price.feeBps, 0, 5000), effectiveFrom: futureErr(price.effectiveFrom) }) : {}));
const discCode = () => clean(disc.code).toUpperCase();
const discErrs = computed(() => {
  if (!tried.disc) return {};
  const c = discCode();
  return compact({
    code: !c ? t('fv.required') : c.length < 3 ? t('fv.minLen', { n: num(3) }) : c.length > 30 ? t('fv.maxLen', { n: num(30) }) : /^[A-Z0-9_-]+$/.test(c) ? undefined : t('fv.format'),
    value: intError(disc.value, 1, disc.kind === 'percent' ? 100 : Number.MAX_SAFE_INTEGER),
    maxUses: intError(disc.maxUses, 1, 1_000_000),
    validTo: futureErr(disc.validTo),
  });
});
const settleErrs = computed(() => (tried.settle ? compact({ orgId: idErr(bal.orgId), amountRial: intError(bal.amountRial, 1), approvalId: idErr(bal.approvalId), evidenceFileId: idErr(bal.evidenceFileId) }) : {}));
const manualErrs = computed(() => (tried.manual ? compact({ orderId: idErr(manual.orderId), evidenceFileId: idErr(manual.evidenceFileId), approvalId: idErr(manual.approvalId), note: textError(manual.note, 3, 1000) }) : {}));
const payoutErrs = computed(() => {
  if (!payoutTried.value) return {};
  const paid = payoutTried.value === 'paid';
  return compact({
    prizeId: idErr(payout.prizeId),
    approvalId: paid ? idErr(payout.approvalId, true) : idErr(payout.approvalId),
    providerRef: textError(payout.providerRef, 0, 120) ?? (paid && !clean(payout.providerRef) && !clean(payout.evidenceFileId) ? t('fv.required') : undefined),
    evidenceFileId: idErr(payout.evidenceFileId, true),
  });
});
const ledgerCheck = computed(() => {
  const from = ledger.from ? toInstant(ledger.from) : null;
  const to = ledger.to ? toInstant(ledger.to) : null;
  return compact({
    from: ledger.from && !from ? t('fv.date') : undefined,
    to: ledger.to && !to ? t('fv.date') : from && to && to <= from ? t('fv.dateOrder') : undefined,
    account: textError(ledger.account, 0, 120),
  });
});
const ledgerErrs = computed(() => (tried.ledger ? ledgerCheck.value : {}));
const ledgerOk = computed(() => !Object.keys(ledgerCheck.value).length);
const rows = (x: Obj[] | undefined) => x ?? [];
const { push } = useToast();
const report = () => {
  if (failure.value) push({ tone: 'danger', message: failure.value.message });
  else if (notice.value) push({ tone: 'success', message: notice.value, duration: 3000 });
};
const toast = async (fn: () => Promise<unknown>, msg = t('fin.done')) => { await act(fn, msg); report(); };
const doRefund = async () => { const p = submitRefund(); if (!p) return; await p; report(); };
const refundOpen = ref(false);
const manualOpen = ref(false);
const running = ref(false);
async function runRecon() {
  if (running.value || acting.value) return;
  running.value = true;
  await toast(() => call.runReconciliation(), t('fin.reconDone'));
  running.value = false;
}
const tab = ref('recon');
const cat = ref<'unknown' | 'disagree' | 'refunds' | 'nocap'>('unknown');
const CATS = [
  { key: 'unknown', icon: 'alert', label: 'fin.unknownPayments' },
  { key: 'disagree', icon: 'refresh', label: 'fin.disagreements' },
  { key: 'refunds', icon: 'wallet', label: 'fin.openRefunds' },
  { key: 'nocap', icon: 'users', label: 'fin.paidNoCapacity' },
] as const;
const lists = computed<Record<typeof cat.value, Obj[]>>(() => ({
  unknown: rows(q.value?.unknownPayments), disagree: rows(q.value?.providerVerifiedAfterFailure), refunds: rows(q.value?.openRefunds), nocap: rows(q.value?.paidWithoutCapacity),
}));
const total = computed(() => Object.values(lists.value).reduce((n, l) => n + l.length, 0));
const tabs = computed(() => [
  { key: 'recon', label: t('fin.reconciliation'), icon: 'refresh' as const, count: total.value },
  { key: 'prices', label: t('fin.pricesTab'), icon: 'ticket' as const },
  { key: 'settle', label: t('fin.settlement'), icon: 'wallet' as const },
  { key: 'prizes', label: t('fin.prizePayout'), icon: 'award' as const },
  { key: 'ledger', label: t('fin.ledgerExport'), icon: 'file' as const },
]);
const cols = computed<QDataTableColumn<Obj>[]>(() => {
  const id = { key: 'id', header: t('fin.colId') };
  const amount = { key: 'amount', header: t('fin.colAmount'), align: 'end' as const };
  if (cat.value === 'nocap') return [id, { key: 'orderId', header: t('pay.orderId') }, amount];
  if (cat.value === 'refunds') return [id, amount, { key: 'reason', header: t('evm.reason') }, { key: 'state', header: t('fin.colState') }];
  return [id, { key: 'orderId', header: t('pay.orderId') }, amount, { key: 'state', header: t('fin.colState') }, { key: 'createdAt', header: t('fin.colTime') }];
});
const KINDS = ['entry', 'ticket', 'subscription', 'organizer_service'].map((k) => ({ value: k, label: k }));
const REASONS = ['withdrawal', 'event_cancelled', 'disqualification', 'postponement', 'capacity_unavailable', 'manual'].map((k) => ({ value: k, label: k }));
const feePct = computed(() => t('fin.feePct', { p: fa((toInt(price.feeBps) ?? 0) / 100) }));
const tomanOf = (v: number | string) => { const n = toInt(v, 1); return n ? toman(n) : ''; };
const priceSubmit = () => {
  tried.price = true;
  if (Object.keys(priceErrs.value).length) return;
  return toast(() => call.priceVersion({ productKey: clean(price.productKey), kind: price.kind, amountRial: toInt(price.amountRial), feeBps: toInt(price.feeBps, 0, 5000), effectiveFrom: price.effectiveFrom ? toInstant(price.effectiveFrom) : new Date().toISOString() }));
};
const priceHistoryLoad = () => {
  const e = productKeyErr();
  if (e) { tried.price = true; return; }
  return toast(async () => { history.value = (await call.priceHistory(clean(price.productKey))).items; });
};
const discSubmit = () => {
  tried.disc = true;
  if (Object.keys(discErrs.value).length) return;
  return toast(() => call.discount({ code: discCode(), kind: disc.kind, value: toInt(disc.value, 1), appliesTo: [disc.appliesTo], maxUses: toInt(disc.maxUses, 1, 1_000_000), validFrom: null, validTo: disc.validTo ? toInstant(disc.validTo) : null }));
};
const balanceLoad = () => {
  tried.settle = true;
  if (idErr(bal.orgId)) return;
  return toast(async () => { bal.payable = (await call.balance(clean(bal.orgId))).payableRial; });
};
const settleSubmit = () => {
  tried.settle = true;
  if (Object.keys(settleErrs.value).length) return;
  return toast(async () => { await call.settle(clean(bal.orgId), { amountRial: toInt(bal.amountRial, 1), approvalId: clean(bal.approvalId), evidenceFileId: clean(bal.evidenceFileId), idempotencyKey: bal.idempotencyKey }); bal.idempotencyKey = key(); tried.settle = false; });
};
const manualSubmit = () => {
  tried.manual = true;
  if (Object.keys(manualErrs.value).length) return;
  return toast(async () => { await call.manualPayment({ orderId: clean(manual.orderId), evidenceFileId: clean(manual.evidenceFileId), approvalId: clean(manual.approvalId), note: manual.note.trim() }); manualOpen.value = false; tried.manual = false; });
};
function payoutStart() {
  payoutTried.value = 'start';
  if (Object.keys(payoutErrs.value).length) return;
  return toast(() => call.prizePayout(clean(payout.prizeId), { approvalId: clean(payout.approvalId), evidenceFileId: null, providerRef: null, expectedVersion: Number(prize.value?.version) }).then(() => prizes.load()));
}
function payoutPaid() {
  payoutTried.value = 'paid';
  if (Object.keys(payoutErrs.value).length) return;
  return toast(() => call.prizePaid(clean(payout.prizeId), { evidenceFileId: cleanOrNull(payout.evidenceFileId), providerRef: cleanOrNull(payout.providerRef), expectedVersion: Number(prize.value?.version) }).then(() => prizes.load()));
}
</script>

<template>
  <QContainer>
    <div class="k-stack p-fin">
      <QPageHeader compact :title="t('nav.finance')" :description="t('fin.lead')">
        <template #actions>
          <QButton variant="secondary" icon="check-circle" href="/finance/approvals">{{ t('nav.approvals') }}</QButton>
          <QButton icon="wallet" @click="refundOpen = true">{{ t('fin.refund') }}</QButton>
        </template>
      </QPageHeader>

      <QTabs v-model="tab" variant="line" :items="tabs" :aria-label="t('nav.finance')">
        <template #panel="{ item }">
          <div v-if="item.key === 'recon'" class="k-stack">
            <QDataState v-if="!q" :state="error ? 'error' : 'loading'" :error="error" skeleton="rows" @retry="load" />
            <template v-else>
              <div class="p-fin-tiles">
                <button v-for="c in CATS" :key="c.key" type="button" class="p-fin-tile" :aria-pressed="cat === c.key" @click="cat = c.key">
                  <QStatTile :label="t(c.label)" :value="fa(lists[c.key].length)" :icon="c.icon" :caption="t('fin.fromQueue')" />
                </button>
              </div>
              <div class="p-fin-bar">
                <p class="p-fin-muted">{{ t('fin.queueHint') }}</p>
                <span class="k-row">
                  <QButton variant="secondary" icon="file" @click="manualOpen = true">{{ t('fin.manualPayment') }}</QButton>
                  <QButton variant="ghost" icon="refresh" :loading="running" @click="runRecon">{{ t('fin.runReconciliation') }}</QButton>
                </span>
              </div>
              <QEmptyState v-if="!total" icon="check-circle" :title="t('fin.queueEmpty')" />
              <QEmptyState v-else-if="!lists[cat].length" compact icon="check" :title="t('fin.catEmpty')" />
              <QDataTable v-else :caption="t(CATS.find((c) => c.key === cat)!.label)" row-header="id" :row-key="(r: Obj) => String(r._id ?? r.registrationId)" :columns="cols" :rows="lists[cat]">
                <template #cell-id="{ row }"><code class="q-mono q-ltr">{{ row._id ?? row.registrationId }}</code></template>
                <template #cell-orderId="{ row }"><code class="q-mono q-ltr">{{ row.orderId }}</code></template>
                <template #cell-amount="{ row }">{{ num(Number(row.amountRial ?? row.totalRial) / 10) }}</template>
                <template #cell-state="{ row }"><QStatusBadge :state="String(row.state)" /></template>
                <template #cell-reason="{ row }"><bdi class="q-ltr">{{ row.reason }}</bdi></template>
                <template #cell-createdAt="{ row }">{{ row.createdAt ? formatJalali(String(row.createdAt)) : '—' }}</template>
              </QDataTable>
            </template>
          </div>

          <div v-else-if="item.key === 'prices'" class="p-fin-cols">
            <QCard>
              <form class="k-stack" novalidate @submit.prevent="priceSubmit">
                <h2 class="h4 p-fin-h">{{ t('fin.prices') }}</h2>
                <QTextField id="pv-k" v-model="price.productKey" :label="t('fin.productKey')" ltr :error="priceErrs.productKey" />
                <QSelect id="pv-t" v-model="price.kind" :label="t('mgmt.kind')" :options="KINDS" />
                <QTextField id="pv-a" v-model="price.amountRial" :label="t('evm.amountRial')" input-mode="numeric" ltr :hint="tomanOf(price.amountRial)" :error="priceErrs.amountRial" />
                <QTextField id="pv-f" v-model="price.feeBps" :label="t('fin.feeBps')" input-mode="numeric" ltr :hint="`${t('fin.feeBpsHint')} · ${feePct}`" :error="priceErrs.feeBps" />
                <QDateField id="pv-e" v-model="price.effectiveFrom" :label="t('fin.effectiveFrom')" with-time disable-past :error="priceErrs.effectiveFrom" />
                <div class="k-row">
                  <QButton type="submit" variant="green" :loading="acting">{{ t('fin.newVersion') }}</QButton>
                  <QButton variant="ghost" icon="clock" :loading="acting" @click="priceHistoryLoad">{{ t('fin.history') }}</QButton>
                </div>
                <ul v-if="history.length" class="p-fin-list">
                  <li v-for="h in history" :key="String(h._id)">v{{ fa(Number(h.version)) }} — <QMoney :rial="Number(h.amountRial)" size="sm" /> — {{ formatJalali(String(h.effectiveFrom)) }}</li>
                </ul>
              </form>
            </QCard>
            <QCard>
              <form class="k-stack" novalidate @submit.prevent="discSubmit">
                <h2 class="h4 p-fin-h">{{ t('fin.discounts') }}</h2>
                <QTextField id="dc-code" v-model="disc.code" :label="t('fin.code')" ltr :max-length="30" :error="discErrs.code" />
                <QSelect id="dc-kind" v-model="disc.kind" :label="t('mgmt.kind')" :options="[{ value: 'percent', label: '%' }, { value: 'amount', label: t('evm.amountRial') }]" />
                <QTextField id="dc-val" v-model="disc.value" :label="t('fin.value')" input-mode="numeric" ltr :error="discErrs.value" />
                <QSelect id="dc-app" v-model="disc.appliesTo" :label="t('fin.appliesTo')" :options="KINDS" />
                <QTextField id="dc-max" v-model="disc.maxUses" :label="t('fin.maxUses')" input-mode="numeric" ltr :error="discErrs.maxUses" />
                <QDateField id="dc-to" v-model="disc.validTo" :label="t('fin.validTo')" with-time disable-past :error="discErrs.validTo" />
                <div><QButton type="submit" variant="green" :loading="acting">{{ t('fin.createDiscount') }}</QButton></div>
              </form>
            </QCard>
          </div>

          <div v-else-if="item.key === 'settle'" class="p-fin-cols">
            <QCard>
              <div class="k-stack">
                <h2 class="h4 p-fin-h">{{ t('fin.settlement') }}</h2>
                <ScopeSelect id="st-o" type="organization" v-model="bal.orgId" :label="t('evm.org')" :error="settleErrs.orgId" />
                <div><QButton variant="secondary" size="sm" :loading="acting" @click="balanceLoad">{{ t('fin.balance') }}</QButton></div>
                <div v-if="bal.payable !== null" class="p-fin-sunken">{{ t('evm.payable') }}: <QMoney :rial="bal.payable" size="lg" /></div>
                <form class="k-stack" novalidate @submit.prevent="settleSubmit">
                  <QTextField id="st-a" v-model="bal.amountRial" :label="t('evm.amountRial')" input-mode="numeric" ltr :hint="tomanOf(bal.amountRial)" :error="settleErrs.amountRial" />
                  <ApprovalSelect id="st-ap" action="finance.payout" scope-id="site" v-model="bal.approvalId" :label="t('evm.approvalId')" :error="settleErrs.approvalId" />
                  <div class="p-fin-ask">
                    <QTextField id="st-why" v-model="why" :label="t('fin.askWhy')" :hint="t('fin.askHint')" :max-length="500" />
                    <QButton variant="secondary" icon="send" :disabled="!whyOk || !bal.orgId || !toInt(bal.amountRial, 1)" :loading="acting" @click="askSettle">{{ t('evm.requestApproval') }}</QButton>
                  </div>
                  <UploadField id="st-ev" document required :label="t('fin.evidence')" visibility="private" scope-type="site" scope-id="site" retention-class="financial_document" :error="settleErrs.evidenceFileId" @uploaded="(f) => (bal.evidenceFileId = f)" />
                  <p class="p-fin-muted">{{ t('fin.idempotencyKey') }}</p><QCode copy>{{ bal.idempotencyKey }}</QCode>
                  <div><QButton type="submit" variant="green" :loading="acting">{{ t('fin.settle') }}</QButton></div>
                </form>
              </div>
            </QCard>
          </div>

          <div v-else-if="item.key === 'prizes'" class="k-stack">
            <QAlert tone="info">{{ t('fin.prizeHelp') }}</QAlert>
            <QCard>
              <div class="k-stack">
                <div class="p-fin-grid">
                  <ScopeSelect id="pp-e" v-model="payout.eventId" type="event" permission="finance.payout" :label="t('ar.event')" />
                  <QSelect id="pp-id" v-model="payout.prizeId" :label="t('fin.prize')" :options="prizeOptions" :placeholder="t('name.pick')" :hint="payout.eventId && prizes.data.value && !prizeOptions.length ? t('name.none') : undefined" :error="payoutErrs.prizeId" />
                  <ApprovalSelect id="pp-ap" action="finance.payout" :scope-id="payout.eventId" v-model="payout.approvalId" :label="t('evm.approvalId')" :error="payoutErrs.approvalId" />
                  <QTextField id="pp-ref" v-model="payout.providerRef" :label="t('fin.providerRef')" ltr :error="payoutErrs.providerRef" />
                  <UploadField id="pp-ev" document :label="t('fin.evidence')" visibility="private" scope-type="site" scope-id="site" retention-class="financial_document" :error="payoutErrs.evidenceFileId" @uploaded="(f) => (payout.evidenceFileId = f)" />
                </div>
                <p v-if="prize?.state === 'defined'" class="p-fin-muted">{{ t('fin.needRecipient') }}</p>
                <div v-if="prize?.state === 'recipient_verified'" class="p-fin-ask">
                  <QSelect id="pp-res" v-model="resultId" :label="t('fin.finalResult')" :hint="resultOptions.length ? t('fin.releaseHint') : t('fin.noFinal')" :options="resultOptions" :placeholder="t('name.pick')" />
                  <QButton variant="green" icon="check" :disabled="!resultId" :loading="acting" @click="release">{{ t('fin.release') }}</QButton>
                </div>
                <div v-if="prize?.state === 'ready_to_pay'" class="p-fin-ask">
                  <QTextField id="pp-why" v-model="why" :label="t('fin.askWhy')" :hint="t('fin.askHint')" :max-length="500" />
                  <QButton variant="secondary" icon="send" :disabled="!whyOk" :loading="acting" @click="askPrize">{{ t('evm.requestApproval') }}</QButton>
                </div>
                <div class="k-row">
                  <QButton variant="green" :loading="acting" @click="payoutStart">{{ t('fin.startPayout') }}</QButton>
                  <QButton variant="secondary" :loading="acting" @click="payoutPaid">{{ t('fin.confirmPaid') }}</QButton>
                </div>
              </div>
            </QCard>
          </div>

          <QCard v-else-if="item.key === 'ledger'">
            <div class="k-stack">
              <div class="p-fin-grid">
                <QDateField id="lg-f" v-model="ledger.from" :label="t('fin.from')" with-time :error="ledgerErrs.from" />
                <QDateField id="lg-t" v-model="ledger.to" :label="t('fin.to')" with-time :error="ledgerErrs.to" />
                <QTextField id="lg-a" v-model="ledger.account" :label="t('fin.account')" ltr :max-length="120" :error="ledgerErrs.account" />
              </div>
              <div><QButton variant="green" icon="download" :href="ledgerOk ? ledgerHref() : undefined" :download="ledgerOk || undefined" @click="tried.ledger = true">{{ t('fin.downloadCsv') }}</QButton></div>
            </div>
          </QCard>
        </template>
      </QTabs>
    </div>

    <QDrawer v-model:open="refundOpen" side="end" :width="460" :title="t('fin.refund')">
      <form id="fin-refund" class="k-stack" novalidate @submit.prevent="doRefund">
        <QTextField id="rf-p" v-model="refund.paymentId" :label="t('fin.paymentId')" required ltr :error="refundErrs.paymentId" />
        <QTextField id="rf-a" v-model="refund.amountRial" :label="t('evm.amountRial')" input-mode="numeric" required ltr :hint="tomanOf(refund.amountRial)" :error="refundErrs.amountRial" />
        <QSelect id="rf-r" v-model="refund.reason" :label="t('evm.reason')" :options="REASONS" />
        <ApprovalSelect id="rf-ap" action="finance.refund.large" scope-id="site" v-model="refund.approvalId" :label="t('evm.approvalId')" :hint="t('fin.approvalHint')" :error="refundErrs.approvalId" />
        <div class="p-fin-ask">
          <QTextField id="rf-why" v-model="why" :label="t('fin.askWhy')" :hint="t('fin.askHint')" :max-length="500" />
          <QButton variant="secondary" icon="send" :disabled="!whyOk || !clean(refund.paymentId) || !toInt(refund.amountRial, 1)" :loading="acting" @click="askRefund">{{ t('evm.requestApproval') }}</QButton>
        </div>
        <UploadField id="rf-ev" document :label="t('fin.evidence')" visibility="private" scope-type="site" scope-id="site" retention-class="financial_document" :hint="t('fin.evidenceHint')" :error="refundErrs.evidenceFileId" @uploaded="(f) => (refund.evidenceFileId = f)" />
      </form>
      <template #footer>
        <QButton variant="secondary" @click="refundOpen = false">{{ t('common.cancel') }}</QButton>
        <QButton type="submit" form="fin-refund" :loading="acting">{{ t('fin.requestRefund') }}</QButton>
      </template>
    </QDrawer>

    <QDrawer v-model:open="manualOpen" side="end" :width="460" :title="t('fin.manualPayment')">
      <form id="fin-manual" class="k-stack" novalidate @submit.prevent="manualSubmit">
        <p class="p-fin-muted">{{ t('fin.manualHelp') }}</p>
        <QTextField id="mp-o" v-model="manual.orderId" :label="t('pay.orderId')" required ltr :error="manualErrs.orderId" />
        <UploadField id="mp-e" document required :label="t('fin.evidence')" visibility="private" scope-type="site" scope-id="site" retention-class="financial_document" :error="manualErrs.evidenceFileId" @uploaded="(f) => (manual.evidenceFileId = f)" />
        <div class="p-fin-ask">
          <QTextField id="mp-why" v-model="why" :label="t('fin.askWhy')" :hint="t('fin.askHint')" :max-length="500" />
          <QButton variant="secondary" icon="send" :disabled="!whyOk || !clean(manual.orderId)" :loading="acting" @click="askManual">{{ t('evm.requestApproval') }}</QButton>
        </div>
        <ApprovalSelect id="mp-a" action="finance.manual_payment" scope-id="site" v-model="manual.approvalId" :label="t('evm.approvalId')" required :error="manualErrs.approvalId" />
        <QTextField id="mp-n" v-model="manual.note" :label="t('fin.note')" required multiline :rows="2" :max-length="1000" :error="manualErrs.note" />
      </form>
      <template #footer>
        <QButton variant="secondary" @click="manualOpen = false">{{ t('common.cancel') }}</QButton>
        <QButton type="submit" form="fin-manual" variant="green" :loading="acting">{{ t('fin.recordManual') }}</QButton>
      </template>
    </QDrawer>
  </QContainer>
</template>

<style scoped>
.p-fin-h { margin: 0; }
.p-fin-tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--grid-gutter); }
@media (max-width: 1200px) { .p-fin-tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.p-fin-tile { all: unset; display: block; cursor: pointer; border-radius: var(--radius-lg); outline: 2px solid transparent; }
.p-fin-tile[aria-pressed='true'] { outline-color: var(--green); }
.p-fin-tile:focus-visible { outline: 3px solid var(--focus-ring); outline-offset: 2px; }
.p-fin-bar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); }
.p-fin-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-caption); }
.p-fin-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr)); gap: var(--space-4); align-items: start; }
.p-fin-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr)); gap: var(--space-4); }
.p-fin-ask { display: flex; flex-wrap: wrap; gap: var(--space-3); align-items: flex-end; }
.p-fin-ask > :first-child { flex: 1 1 200px; }
.p-fin-list { margin: 0; padding-inline-start: var(--space-5); }
.p-fin-sunken { padding: var(--space-4); background: var(--surface-sunken); border-radius: var(--radius-md); }
</style>
