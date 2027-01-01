<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { QAlert, QButton, QCard, QCheckbox, QCode, QConfirmDialog, QContainer, QDataState, QDateField, QFacts, QIcon, QMoney, QPageHeader, QSelect, QStatusBadge, QTabs, QTextField, fa, useToast } from '@esp/ui';
import type { ApiClientError } from '../api/client';
import { esp03 } from '../api/esp03';
import { esp04 as esp04Api } from '../api/esp04';
import { esp05 as esp05Api, type Impact } from '../api/esp05';
import { toClientError } from '../errors';
import { t } from '../i18n';
import { useLoad } from '../useLoad';
import { clean, cleanOrNull, compact, intError, textError, toInstant, toInt } from '../validators';
import ApprovalSelect from '../components/ApprovalSelect.vue';
import EventAwards from '../components/EventAwards.vue';
import EventSanctions from '../components/EventSanctions.vue';
import NameOf from '../components/NameOf.vue';
import EntrantSelect from '../components/EntrantSelect.vue';
import PersonField from '../components/PersonField.vue';
/**
 * Organizer / head referee results desk: officials (REF-001), correction impact tool (RES-006..008), sanctions
 * (REF-004), special awards (END-005) and the finish/close/archive gates (END-001..007).
 */
const esp04: typeof esp04Api = esp04Api;
const esp05: typeof esp05Api = esp05Api;
const route = useRoute();
const eventId = computed(() => String(route.params['id']));
const { data, error, load } = useLoad(async () => {
  const [ev, officials, matches, corrections, blockers] = await Promise.all([
    esp03.manage(eventId.value),
    esp05.officials(eventId.value).catch(() => ({ items: [] })),
    esp04.schedule(eventId.value, { limit: 200 }),
    esp05.corrections(eventId.value).catch(() => ({ items: [] })),
    esp05.blockers(eventId.value),
  ]);
  cls.version = ev.event.version;
  return { ev, officials: officials.items, matches: matches.items, corrections: corrections.items, blockers };
});
const failure = ref<ApiClientError | null>(null);
const notice = ref('');
const busy = ref(false);
async function act(fn: () => Promise<unknown>, ok = t('case.saved')) {
  if (busy.value) return;
  busy.value = true;
  failure.value = null;
  notice.value = '';
  try {
    await fn();
    notice.value = ok;
    await load();
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}
// client-side mirror of the ESP-05 contracts (integrity.ts): errors show after the first submit of each form
const tried = reactive<Record<string, boolean>>({});
type Build = () => Record<string, string | undefined>;
const shown = (key: string, build: Build) => (tried[key] ? compact(build()) : {});
function guard(key: string, build: Build, fn: () => Promise<unknown>, ok?: string) {
  tried[key] = true;
  if (busy.value || Object.keys(compact(build())).length) return;
  tried[key] = false;
  return act(fn, ok);
}
// an override reason only counts with >= 5 characters (OfficialsService.assign), so a shorter one is refused here
const vOfc: Build = () => ({ principalId: textError(ofc.principalId, 1, 64), override: ofc.override.trim() ? textError(ofc.override, 5, 500) : undefined });
const vPreview: Build = () => ({ matchId: cor.matchId ? undefined : t('fv.choose') });
const vCorrect: Build = () => ({ ...vPreview(), reason: textError(cor.reason, 5, 2000), approvalId: textError(cor.approvalId, 1, 64) });
const vApproval: Build = () => ({ ...vPreview(), reason: textError(cor.reason, 5, 2000) });
const vSnc: Build = () => {
  const pen = snc.type === 'point_penalty';
  const until = Date.parse(toInstant(snc.until) ?? '');
  return {
    subjectRef: textError(snc.subjectRef, 1, 64), displayName: textError(snc.displayName, 0, 120),
    points: pen ? intError(snc.points, 1, 1000) : undefined, stageId: pen ? textError(snc.stageId, 1, 64) : undefined,
    // a temporary suspension needs a future end (SanctionService.issue)
    until: snc.type !== 'suspension_temporary' ? undefined : !snc.until ? t('fv.required') : Number.isNaN(until) || until <= Date.now() ? t('fv.date') : undefined,
    clauseKey: textError(snc.clauseKey, 1, 120), reason: textError(snc.reason, 5, 2000),
  };
};
const vCls: Build = () => ({ version: intError(clsVersion.value, 0), approvalId: textError(cls.approvalId, 0, 64) });
const ofc = reactive({ principalId: '', role: 'referee', matchId: '', override: '' });
const cor = reactive({ matchId: '', winnerSide: 1 as 0 | 1, reason: '', approvalId: '', impact: null as Impact | null });
const snc = reactive({ subjectKind: 'participation', subjectRef: '', displayName: '', type: 'warning', points: '1', stageId: '', until: null as string | null, clauseKey: '', reason: '' });
const cls = reactive({ version: 0, approvalId: '' });
const clsVer = () => toInt(clsVersion.value, 0);
const report = ref<Record<string, unknown> | null>(null);
const finals = computed(() => (data.value?.matches ?? []).filter((m) => m.state === 'final'));
const outcome = () => ({ kind: 'win' as const, winnerSide: cor.winnerSide, scores: null, maps: null });
async function preview() {
  tried['preview'] = true;
  if (busy.value || Object.keys(compact(vPreview())).length) return;
  busy.value = true;
  failure.value = null;
  try {
    cor.impact = await esp05.preview(cor.matchId, outcome());
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}
/** An approval covers exactly these values; the correction or the reopening must match them later. */
async function requestApproval(action: 'match.result.correct' | 'event.close', payload: Record<string, unknown> = {}) {
  if (action === 'match.result.correct') {
    tried['approval'] = true;
    if (Object.keys(compact(vApproval())).length) return;
  }
  if (busy.value) return;
  busy.value = true;
  failure.value = null;
  try {
    const a = await esp05.requestApproval(action, action === 'event.close' ? { type: 'event', id: eventId.value } : { type: 'match', id: cor.matchId }, payload, action === 'event.close' ? 'close the event' : cor.reason.trim());
    if (action === 'event.close') cls.approvalId = a.id;
    else cor.approvalId = a.id;
    notice.value = t('res.approvalRequested', { id: a.id });
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}
const sanctionBody = () => ({
  subject: { kind: snc.subjectKind, ref: clean(snc.subjectRef), displayName: snc.displayName.trim() || clean(snc.subjectRef) },
  scope: { kind: 'event', id: eventId.value }, type: snc.type, points: snc.type === 'point_penalty' ? toInt(snc.points, 1, 1000) : null, stageId: snc.type === 'point_penalty' ? clean(snc.stageId) : null,
  until: snc.type === 'suspension_temporary' ? toInstant(snc.until) : null, reason: snc.reason.trim(), clauseKey: clean(snc.clauseKey), caseId: null,
});
const { push } = useToast();
watch(notice, (n) => { if (n) push({ tone: 'success', message: n, duration: 3000 }); });
watch(failure, (f) => { if (f) push({ tone: 'danger', message: f.message }); });
const tab = ref('officials');
const tabs = computed(() => [
  { key: 'officials', label: t('res.officials'), icon: 'users' as const, count: data.value?.officials.length ?? 0 },
  { key: 'correction', label: t('res.correction'), icon: 'edit' as const },
  { key: 'sanctions', label: t('res.sanctions'), icon: 'alert' as const },
  { key: 'awards', label: t('ea.tab'), icon: 'award' as const },
  { key: 'close', label: t('res.close'), icon: 'check-circle' as const },
]);
const ROLES = ['referee', 'head_referee', 'appeal_authority'];
const roleOpts = computed(() => ROLES.map((r) => ({ value: r, label: t(`res.role.${r}` as never) })));
type M = { id: string; sides: Array<{ displayName: string }>; slot?: { key?: string } | null };
const matchLabel = (m: M) => `${m.slot?.key ?? m.id} — ${m.sides.map((s) => s.displayName).join(' / ')}`;
const matchOpts = computed(() => [{ value: '', label: t('res.wholeEvent') }, ...(data.value?.matches ?? []).map((m) => ({ value: m.id, label: matchLabel(m as M) }))]);
const finalOpts = computed(() => finals.value.map((m) => ({ value: m.id, label: matchLabel(m as M) })));
const winner = computed({ get: () => String(cor.winnerSide), set: (v: string) => { cor.winnerSide = v === '0' ? 0 : 1; cor.impact = null; } });
const corMatch = computed({ get: () => cor.matchId, set: (v: string) => { cor.matchId = v; cor.impact = null; } });
const impactFacts = computed(() => {
  const i = cor.impact;
  if (!i) return [];
  return [
    { label: t('res.slots'), value: fa(i.slots.length) }, { label: t('res.reset'), value: fa(i.resetMatches.length) },
    { label: t('res.standings'), value: fa(i.standings.length) }, { label: t('res.ratings'), value: fa(i.ratingEvents) },
    { label: t('res.honors'), value: fa(i.honors.length) }, { label: t('res.prizes'), value: fa(i.prizes.length) },
    { label: t('res.quotas'), value: fa(i.quotas.length) },
  ];
});
const sncRev = ref(0); // remounts the list after a new sanction
const integ = reactive({ requireDemo: false, antiCheat: false });
watch(() => data.value?.ev.event.config, (c) => { const x = (c as { integrity?: Partial<typeof integ> } | undefined)?.integrity; integ.requireDemo = !!x?.requireDemo; integ.antiCheat = !!x?.antiCheat; });
const SNC_TYPES = ['warning', 'point_penalty', 'disqualification', 'suspension_temporary', 'suspension_permanent'];
const unassign = ref<string | null>(null);
const clsVersion = ref('');
watch(() => cls.version, (v) => { clsVersion.value = String(v); }, { immediate: true });
const checks = computed(() => {
  const b = data.value?.blockers;
  if (!b) return [];
  return [
    { ok: !b.unfinishedStages.length, label: t('res.chkStages'), detail: b.unfinishedStages.length ? t('res.unfinishedStages', { n: fa(b.unfinishedStages.length) }) : '' },
    { ok: !b.openMatches.length, label: t('res.chkMatches'), detail: b.openMatches.length ? t('res.openMatches', { n: fa(b.openMatches.length) }) : '' },
    { ok: !b.openCases.length, label: t('res.chkCases'), detail: '' },
    { ok: !b.corrections.length, label: t('res.chkCorrections'), detail: '' },
    { ok: !b.openObligationsRial, label: t('res.obligations'), detail: '' },
  ];
});
</script>

<template>
  <QContainer>
    <div class="k-stack p-res">
      <QPageHeader compact :title="t('res.title')" :description="t('res.lead')" :breadcrumb="[{ label: t('oa.crumb'), href: '/organizer' }, { label: t('res.title') }]">
        <template #actions><QButton variant="secondary" size="sm" icon="download" :disabled="!data" @click="act(async () => { report = await esp05.eventReport(eventId); }, '')">{{ t('res.report') }}</QButton></template>
      </QPageHeader>
      <QAlert v-if="failure" tone="danger">{{ failure.message }}</QAlert>

      <QDataState v-if="!data" :state="error ? 'error' : 'loading'" :error="error" skeleton="rows" @retry="load" />
      <QTabs v-else v-model="tab" :items="tabs" :aria-label="t('res.title')">
        <template #panel="{ item }">
          <!-- officials -->
          <div v-if="item.key === 'officials'" class="k-stack">
            <QAlert tone="info">{{ t('res.officialsHint') }}</QAlert>
            <QCard padding="none">
              <ul class="p-res-rows">
                <li v-for="o in data.officials" :key="o._id">
                  <span><NameOf :id="o.principalId" /> — <strong>{{ t(`res.role.${o.role}` as never) }}</strong>
                    <span class="p-res-muted"> · {{ o.matchId ? `${t('case.match')} ${o.matchId}` : t('res.wholeEvent') }}</span></span>
                  <QButton size="sm" variant="ghost" @click="unassign = o._id">{{ t('res.remove') }}</QButton>
                </li>
                <li v-if="!data.officials.length" class="p-res-muted">{{ t('res.noOfficials') }}</li>
              </ul>
            </QCard>
            <QCard>
              <form class="p-res-grid k-fields" novalidate @submit.prevent="guard('ofc', vOfc, () => esp05.assignOfficial(eventId, { principalId: clean(ofc.principalId), role: ofc.role, matchId: ofc.matchId || null, overrideReason: cleanOrNull(ofc.override) }))">
                <PersonField id="ofc-p" v-model="ofc.principalId" :label="t('res.principal')" :error="shown('ofc', vOfc).principalId" />
                <QSelect id="ofc-r" v-model="ofc.role" :label="t('res.roleLabel')" :options="roleOpts" />
                <QSelect id="ofc-m" v-model="ofc.matchId" :label="t('case.match')" :options="matchOpts" />
                <QTextField id="ofc-o" v-model="ofc.override" :label="t('res.override')" :max-length="500" :error="shown('ofc', vOfc).override" />
                <div><QButton type="submit" variant="green" icon="plus" :loading="busy">{{ t('res.appoint') }}</QButton></div>
              </form>
            </QCard>
          </div>

          <!-- correction -->
          <div v-else-if="item.key === 'correction'" class="k-stack">
            <div class="p-res-cols">
              <QCard>
                <div class="k-stack">
                  <QSelect id="cor-m" v-model="corMatch" :label="t('case.match')" :placeholder="'—'" :options="finalOpts" :error="shown('preview', vPreview).matchId ?? shown('approval', vApproval).matchId ?? shown('correct', vCorrect).matchId" />
                  <QSelect id="cor-w" v-model="winner" :label="t('case.winnerSide')" :options="[{ value: '0', label: t('case.side', { n: fa(1) }) }, { value: '1', label: t('case.side', { n: fa(2) }) }]" />
                  <QTextField id="cor-r" v-model="cor.reason" :label="t('evm.reason')" multiline :rows="2" :max-length="2000" :error="shown('approval', vApproval).reason ?? shown('correct', vCorrect).reason" />
                  <div class="k-row">
                    <QButton variant="secondary" :loading="busy" @click="preview">{{ t('res.preview') }}</QButton>
                    <QButton variant="ghost" :disabled="busy" @click="requestApproval('match.result.correct', { outcome: outcome() })">{{ t('res.requestApproval') }}</QButton>
                    <QButton variant="ghost" :disabled="busy" @click="requestApproval('match.result.correct', { reopen: true })">{{ t('res.requestReopenApproval') }}</QButton>
                  </div>
                </div>
              </QCard>
              <QCard>
                <div v-if="cor.impact" class="k-stack">
                  <QAlert v-if="cor.impact.startedDependents.length" tone="danger">{{ t('res.blocked', { n: fa(cor.impact.startedDependents.length) }) }}</QAlert>
                  <QFacts :items="impactFacts" :columns="3" dense />
                  <ul v-if="cor.impact.standings.length" class="p-res-list"><li v-for="s in cor.impact.standings" :key="s.id"><bdi class="q-ltr">{{ s.id }}</bdi>: {{ s.rankBefore != null ? fa(s.rankBefore) : '—' }} ← {{ s.rankAfter != null ? fa(s.rankAfter) : '—' }}</li></ul>
                  <ul v-if="cor.impact.prizes.length" class="p-res-list"><li v-for="p in cor.impact.prizes" :key="p.id">{{ p.title }} — <QMoney :rial="p.amountRial" size="sm" /> <QStatusBadge :state="p.state" /></li></ul>
                  <ApprovalSelect id="cor-a" action="match.result.correct" :scope-id="cor.matchId" v-model="cor.approvalId" :label="t('res.approvalId')" :error="shown('correct', vCorrect).approvalId" />
                  <div class="k-row">
                    <QButton :loading="busy" @click="guard('correct', vCorrect, () => esp05.correct(cor.matchId, { outcome: outcome(), reason: cor.reason.trim(), approvalId: clean(cor.approvalId), caseId: null }))">{{ t('res.apply') }}</QButton>
                    <QButton variant="secondary" :disabled="busy" @click="guard('correct', vCorrect, () => esp05.reopen(cor.matchId, cor.reason.trim(), clean(cor.approvalId)))">{{ t('res.reopen') }}</QButton>
                  </div>
                  <p class="p-res-muted">{{ t('res.correctionHint') }}</p>
                </div>
                <p v-else class="p-res-muted">{{ t('res.previewFirst') }}</p>
              </QCard>
            </div>
            <QCard v-if="data.corrections.length" padding="none">
              <ul class="p-res-rows">
                <li v-for="c in data.corrections" :key="c._id">
                  <span><code class="q-mono q-ltr">{{ c._id }}</code> <QStatusBadge :state="c.state" /> <span class="p-res-muted q-ltr">{{ c.steps.join(' → ') }}</span>
                    <span v-if="c.error" class="p-res-err"> {{ c.error }}</span></span>
                  <span class="k-row">
                    <RouterLink v-if="c.caseId" :to="`/cases/${c.caseId}`">{{ t('res.case') }}</RouterLink>
                    <QButton v-if="c.state === 'failed'" size="sm" variant="secondary" icon="refresh" @click="act(() => esp05.resume(c._id))">{{ t('res.resume') }}</QButton>
                  </span>
                </li>
              </ul>
            </QCard>
          </div>

          <!-- sanctions -->
          <div v-else-if="item.key === 'sanctions'" class="k-stack">
            <QAlert tone="info">{{ t('res.sanctionHint') }}</QAlert>
            <QCard>
              <form class="k-stack" novalidate @submit.prevent="guard('snc', vSnc, () => esp05.issueSanction(sanctionBody()).then(() => { sncRev += 1; }))">
                <div class="p-res-grid k-fields">
                  <QSelect id="snc-k" v-model="snc.subjectKind" :label="t('res.subjectKind')" :options="[{ value: 'participation', label: t('res.participation') }, { value: 'principal', label: t('res.person') }, { value: 'team', label: t('res.team') }]" />
                  <EntrantSelect id="snc-r" :key="snc.subjectKind" v-model="snc.subjectRef" :event-id="eventId" :pick="snc.subjectKind as 'team'" :label="t('res.subjectRef')" @name="(n) => (snc.displayName = n)" :error="shown('snc', vSnc).subjectRef" />
                  <QSelect id="snc-t" v-model="snc.type" :label="t('res.sanctionType')" :options="SNC_TYPES.map((x) => ({ value: x, label: t(`snc.type.${x}` as never) }))" />
                  <QTextField v-if="snc.type === 'point_penalty'" id="snc-p" v-model="snc.points" :label="t('res.points')" input-mode="numeric" ltr :error="shown('snc', vSnc).points" />
                  <QSelect v-if="snc.type === 'point_penalty'" id="snc-s" v-model="snc.stageId" :label="t('events.stage')" :options="(data?.ev.stages ?? []).map((s) => ({ value: s.id, label: s.name }))" :placeholder="t('name.pick')" :error="shown('snc', vSnc).stageId" />
                  <QDateField v-if="snc.type === 'suspension_temporary'" id="snc-u" v-model="snc.until" :label="t('res.until')" with-time disable-past :error="shown('snc', vSnc).until" />
                  <QTextField id="snc-c" v-model="snc.clauseKey" :label="t('case.clauseKey')" :hint="t('case.clauseHint')" ltr :max-length="120" :error="shown('snc', vSnc).clauseKey" />
                </div>
                <QTextField id="snc-re" v-model="snc.reason" :label="t('evm.reason')" multiline :rows="2" :max-length="2000" :error="shown('snc', vSnc).reason" />
                <div><QButton type="submit" variant="danger" :loading="busy">{{ t('res.issue') }}</QButton></div>
              </form>
            </QCard>
            <EventSanctions :key="sncRev" :event-id="eventId" />
            <QCard>
              <form class="k-stack" novalidate @submit.prevent="act(() => esp05.setIntegrity(eventId, { ...integ }))">
                <h3 class="p-res-h">{{ t('es.integrity') }}</h3>
                <QCheckbox :model-value="integ.requireDemo" :label="t('es.demo')" @update:model-value="(v) => (integ.requireDemo = !!v)" />
                <QCheckbox :model-value="integ.antiCheat" :label="t('es.antiCheat')" @update:model-value="(v) => (integ.antiCheat = !!v)" />
                <p class="p-res-muted">{{ t('es.integrityHint') }}</p>
                <div><QButton type="submit" variant="secondary" :loading="busy">{{ t('mgmt.save') }}</QButton></div>
              </form>
            </QCard>
          </div>

          <EventAwards v-else-if="item.key === 'awards'" :event-id="eventId" />

          <!-- close-out -->
          <div v-else class="k-stack">
            <QCard padding="none">
              <ul class="p-res-rows">
                <li v-for="c in checks" :key="c.label">
                  <span class="k-row"><QIcon :name="c.ok ? 'check-circle' : 'x'" :class="c.ok ? 'p-res-ok' : 'p-res-err'" /> <span>{{ c.label }}<span v-if="c.detail" class="p-res-muted"> — {{ c.detail }}</span></span></span>
                </li>
                <li v-for="c in data.blockers.openCases" :key="c.id"><RouterLink :to="`/cases/${c.id}`">{{ t('res.openCase') }} — {{ t(`case.cat.${c.category}` as never) }}</RouterLink></li>
                <li v-for="c in data.blockers.corrections" :key="c.id"><span>{{ t('res.openCorrection') }} <code class="q-mono q-ltr">{{ c.id }}</code> <QStatusBadge :state="c.state" /></span></li>
                <li><span>{{ t('res.obligations') }}: <QMoney :rial="data.blockers.openObligationsRial" size="sm" /></span></li>
              </ul>
            </QCard>
            <QCard>
              <div class="k-stack">
                <div class="p-res-grid k-fields">
                  <QTextField id="cl-v" v-model="clsVersion" :label="t('res.version')" input-mode="numeric" ltr :error="shown('cls', vCls).version" />
                  <ApprovalSelect id="cl-a" action="event.close" :scope-id="eventId" v-model="cls.approvalId" :label="t('res.approvalId')" :error="shown('cls', vCls).approvalId" />
                </div>
                <div class="k-row">
                  <QButton variant="green" :disabled="!data.blockers.canFinish || busy" @click="guard('cls', vCls, () => esp05.finish(eventId, clsVer()!))">{{ t('res.finish') }}</QButton>
                  <QButton variant="secondary" @click="requestApproval('event.close')">{{ t('res.requestCloseApproval') }}</QButton>
                  <QButton :disabled="!data.blockers.canClose || busy" @click="guard('cls', vCls, () => esp05.close(eventId, clsVer()!, cleanOrNull(cls.approvalId)), t('res.closed'))">{{ t('res.closeEvent') }}</QButton>
                  <QButton variant="ghost" :disabled="busy" @click="guard('cls', vCls, () => esp05.archive(eventId, clsVer()!))">{{ t('res.archive') }}</QButton>
                </div>
                <p class="p-res-muted">{{ t('res.closeHint') }}</p>
              </div>
            </QCard>
          </div>
        </template>
      </QTabs>
      <QCode v-if="report" block copy class="p-res-report">{{ JSON.stringify(report, null, 2) }}</QCode>
    </div>
    <QConfirmDialog
      :open="!!unassign" :require-reason="false" :title="t('res.remove')" :message="t('res.removeBody')" :confirm-label="t('res.remove')" :cancel-label="t('common.cancel')"
      @close="unassign = null" @confirm="() => { const id = unassign; unassign = null; if (id) act(() => esp05.unassignOfficial(id)); }"
    />
  </QContainer>
</template>

<style scoped>
.p-res-rows { margin: 0; padding: 0; list-style: none; }
.p-res-rows > li { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); padding: var(--space-3) var(--space-4); border-block-end: 1px solid var(--line); }
.p-res-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr)); gap: var(--space-4); }
.p-res-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 360px), 1fr)); gap: var(--space-4); align-items: start; }
.p-res-h { margin: 0; font-size: var(--text-md); font-weight: 800; }
.p-res-list { margin: 0; padding-inline-start: var(--space-5); }
.p-res-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-caption); }
.p-res-err { color: var(--danger-text); }
.p-res-ok { color: var(--green-text); }
.p-res-report { max-block-size: 20rem; overflow: auto; }
</style>
