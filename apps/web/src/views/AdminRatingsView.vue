<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { QAlert, QBadge, QButton, QCard, QConfirmDialog, QContainer, QDataState, QPageHeader, QSection, QSelect, QStatusBadge, QTextField, fa, num, useToast } from '@esp/ui';
import type { ApiClientError } from '../api/client';
import { esp05 as esp05Api, type RatingSystem } from '../api/esp05';
import { toClientError } from '../errors';
import { t } from '../i18n';
import { useLoad } from '../useLoad';
import { clean, compact, contractErrors, textError } from '../validators';
import { RatingSystemSchema } from '@esp/contracts';
import GameSelect from '../components/GameSelect.vue';
import NameOf from '../components/NameOf.vue';
/**
 * RANK-001/002/005/006 rating systems: draft → publish (starts a resumable build) → owner approval by someone other
 * than the author. Also the review queue for declared achievements (AWD-004).
 */
const esp05: typeof esp05Api = esp05Api;
const { data, error, load } = useLoad(async () => ({
  systems: (await esp05.systems({ drafts: true })).items,
  queue: (await esp05.declaredQueue().catch(() => ({ items: [] }))).items,
}));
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
const f = reactive({ gameId: '', mode: '', platform: '', subject: 'player', model: 'glicko2', initialRating: 1500, initialRd: 350, vol: 0.06, tau: 0.5, periodDays: 7, placement: '', kill: 1, source: '', inactivityDays: 180, regionBasis: '', eligibility: '', weight: 1 });
const approveRef = reactive<Record<string, string>>({});
const builds = ref<Record<string, Array<Record<string, unknown>>>>({});
const body = () => ({
  gameId: clean(f.gameId), mode: clean(f.mode), platform: clean(f.platform) || null, subject: f.subject, model: f.model,
  params: f.model === 'glicko2' ? { initialRating: f.initialRating, initialRd: f.initialRd, initialVolatility: f.vol, tau: f.tau, periodDays: f.periodDays } : { placementPoints: clean(f.placement).split(/[,،\s]+/).filter(Boolean).map(Number), killPoints: f.kill, source: f.source.trim() },
  seasonId: null, carry: { kind: 'reset', factor: null }, inactivityDays: f.inactivityDays, tiebreak: ['games'], regionBasis: f.regionBasis.trim(), eventWeights: { standard: f.weight }, eligibility: f.eligibility.trim(),
});
async function showBuilds(id: string) {
  try {
    builds.value[id] = (await esp05.builds(id)).items;
  } catch (e) {
    failure.value = toClientError(e);
  }
}
// client-side mirror of POST /ratings/systems (RatingSystemSchema)
const tried = ref(false);
const errs = computed(() => {
  if (!tried.value) return {} as Record<string, string>;
  const c = contractErrors(RatingSystemSchema, body());
  const rng = (v: number, min: number, max: number, int = false, exMin = false, exMax = false) =>
    !Number.isFinite(v) || (int && !Number.isInteger(v)) ? t('fv.int') : v < min || (exMin && v === min) ? t('fv.min', { n: num(min) }) : v > max || (exMax && v === max) ? t('fv.max', { n: num(max) }) : undefined;
  const glicko = f.model === 'glicko2';
  const pts = clean(f.placement).split(/[,،\s]+/).filter(Boolean).map(Number);
  return compact({
    gameId: c['gameId'], mode: c['mode'], platform: c['platform'], inactivityDays: c['inactivityDays'], regionBasis: c['regionBasis'], eligibility: c['eligibility'],
    weight: rng(f.weight, 0, 3, false, true),
    initialRating: glicko ? rng(f.initialRating, 0, 5000) : undefined, initialRd: glicko ? rng(f.initialRd, 0, 500, false, true) : undefined,
    vol: glicko ? rng(f.vol, 0, 1, false, true, true) : undefined, tau: glicko ? rng(f.tau, 0.2, 1.2) : undefined, periodDays: glicko ? rng(f.periodDays, 1, 365, true) : undefined,
    placement: glicko ? undefined : !pts.length ? t('fv.required') : pts.length > 100 ? t('fv.maxItems', { n: num(100) }) : pts.some((v) => !Number.isInteger(v) || v < 0) ? t('fv.int') : undefined,
    kill: glicko ? undefined : rng(f.kill, 0, Number.MAX_SAFE_INTEGER, true), source: glicko ? undefined : textError(f.source, 3, 300),
  });
});
async function create() {
  tried.value = true;
  if (busy.value || Object.keys(errs.value).length) return;
  const s = revising.value;
  await act(() => (s ? esp05.reviseSystem(s.id, { params: body().params, eventWeights: { ...s.eventWeights, standard: f.weight } }) : esp05.createSystem(body())));
  if (!failure.value) cancelRevise();
}
/** RANK-002/005: new parameters make a new version, drop the official approval and rebuild the table */
const revising = ref<RatingSystem | null>(null);
function revise(s: RatingSystem) {
  const x = s.params as Record<string, unknown>;
  Object.keys(rawNum).forEach((k) => delete rawNum[k as NumKey]);
  Object.assign(f, { gameId: s.gameId, mode: s.mode, platform: s.platform ?? '', subject: s.subject, model: s.model, inactivityDays: s.inactivityDays, regionBasis: s.regionBasis, eligibility: s.eligibility, weight: s.eventWeights['standard'] ?? 1 });
  if (s.model === 'glicko2') Object.assign(f, { initialRating: x['initialRating'], initialRd: x['initialRd'], vol: x['initialVolatility'], tau: x['tau'], periodDays: x['periodDays'] });
  else Object.assign(f, { placement: (x['placementPoints'] as number[]).join(', '), kill: x['killPoints'], source: x['source'] });
  revising.value = s;
  tried.value = false;
  document.getElementById('create')?.scrollIntoView?.({ behavior: 'smooth' });
}
function cancelRevise() {
  revising.value = null;
  tried.value = false;
}
const retiring = ref<RatingSystem | null>(null);
const apRefErr = (id: string) => ((approveRef[id] ?? '').trim() ? textError(approveRef[id], 5, 300) : undefined);
const { push } = useToast();
watch(notice, (n) => { if (n) push({ tone: 'success', message: n, duration: 3000 }); });
type NumKey = 'initialRating' | 'initialRd' | 'vol' | 'tau' | 'periodDays' | 'kill' | 'inactivityDays' | 'weight';
// keep what was typed (a half-typed "0." must stay editable); an unparsable value becomes NaN so validation reports it
const rawNum = reactive<Partial<Record<NumKey, string>>>({});
const nf = (k: NumKey) => computed({ get: () => rawNum[k] ?? String(f[k]), set: (v: string) => { rawNum[k] = v; const n = clean(v); f[k] = n === '' ? Number.NaN : Number(n); } });
const N = { initialRating: nf('initialRating'), initialRd: nf('initialRd'), vol: nf('vol'), tau: nf('tau'), periodDays: nf('periodDays'), kill: nf('kill'), inactivityDays: nf('inactivityDays'), weight: nf('weight') };
</script>

<template>
  <QContainer>
    <div class="k-stack p-rsys">
      <QPageHeader compact :title="t('rsys.title')" :description="t('rsys.lead')" :breadcrumb="[{ label: t('shell.platform_admin'), href: '/admin' }, { label: t('rsys.title') }]" />
      <QAlert v-if="failure" tone="danger">{{ failure.message }}</QAlert>
      <QDataState v-if="!data" :state="error ? (error.code === 'FORBIDDEN' ? 'forbidden' : 'error') : 'loading'" skeleton="rows" @retry="load" />
      <template v-else>
        <QSection id="systems" small :title="t('rsys.systems')">
          <p v-if="!data.systems.length" class="p-rsys-muted">{{ t('rsys.none') }}</p>
          <div class="k-stack">
            <QCard v-for="s in data.systems" :key="s.id">
              <div class="k-stack">
                <div class="p-rsys-head">
                  <strong><NameOf :id="s.gameId" /> · {{ s.mode }} · {{ s.model === 'glicko2' ? 'Glicko-2' : s.model }} (v{{ fa(s.version) }})</strong>
                  <span class="k-row"><QBadge tone="neutral">{{ t(`rank.subject.${s.subject}` as never) }}</QBadge><QStatusBadge :state="s.state" /></span>
                </div>
                <p class="p-rsys-muted">
                  <QBadge :tone="s.label.official ? 'success' : 'warning'">{{ s.label.official ? t('rank.official') : t('rank.unapproved') }}</QBadge>
                  <span v-if="s.approval" dir="auto"> {{ s.approval.reference }}</span>
                </p>
                <div class="k-row">
                  <QButton v-if="s.state === 'draft'" size="sm" variant="primary" :disabled="busy" @click="act(() => esp05.publishSystem(s.id))">{{ t('rsys.publish') }}</QButton>
                  <template v-if="s.state === 'published' && !s.approval">
                    <QTextField :id="`ap-${s.id}`" v-model="approveRef[s.id]" :label="t('rsys.reference')" hide-label :placeholder="t('rsys.reference')" :error="apRefErr(s.id)" />
                    <QButton size="sm" variant="green" :disabled="busy || (approveRef[s.id] ?? '').trim().length < 5 || !!apRefErr(s.id)" @click="act(() => esp05.approveSystem(s.id, (approveRef[s.id] ?? '').trim()))">{{ t('rsys.approve') }}</QButton>
                  </template>
                  <QButton v-if="s.state !== 'retired'" size="sm" variant="secondary" :disabled="busy" @click="revise(s)">{{ t('rsys.revise') }}</QButton>
                  <QButton v-if="s.state === 'published'" size="sm" variant="danger" :disabled="busy" @click="retiring = s">{{ t('rsys.retire') }}</QButton>
                  <QButton size="sm" variant="ghost" @click="showBuilds(s.id)">{{ t('rsys.builds') }}</QButton>
                </div>
                <ul v-if="builds[s.id]" class="p-rsys-log">
                  <li v-for="b in builds[s.id]" :key="String(b['_id'])"><bdi class="q-ltr q-mono">{{ b['_id'] }}</bdi> <QStatusBadge :state="String(b['state'])" /> {{ num(Number(b['processed'])) }}<span v-if="b['error']" class="p-rsys-err" dir="auto"> {{ b['error'] }}</span></li>
                </ul>
              </div>
            </QCard>
          </div>
        </QSection>

        <QSection id="create" small :title="revising ? t('rsys.reviseTitle') : t('rsys.create')" :description="revising ? t('rsys.reviseHint') : t('rsys.createHint')">
          <QCard>
            <form class="k-stack" novalidate @submit.prevent="create">
              <div class="p-rsys-form">
                <p v-if="revising" class="p-rsys-muted"><strong><NameOf :id="revising.gameId" /> · {{ revising.mode }} (v{{ fa(revising.version) }})</strong></p>
                <template v-else>
                  <GameSelect id="rs-g" v-model="f.gameId" :label="t('rsys.game')" :error="errs.gameId" />
                  <QTextField id="rs-m" v-model="f.mode" :label="t('rsys.mode')" ltr :error="errs.mode" />
                  <QTextField id="rs-p" v-model="f.platform" :label="t('rsys.platform')" ltr :error="errs.platform" />
                  <QSelect id="rs-s" v-model="f.subject" :label="t('rsys.subject')" :options="[{ value: 'player', label: t('rank.subject.player') }, { value: 'team', label: t('rank.subject.team') }]" />
                  <QSelect id="rs-mo" v-model="f.model" :label="t('rsys.model')" :options="[{ value: 'glicko2', label: 'Glicko-2' }, { value: 'lobby_points', label: t('rsys.lobbyPoints') }]" />
                </template>
                <template v-if="f.model === 'glicko2'">
                  <QTextField id="rs-r" v-model="N.initialRating.value" :label="t('rsys.initialRating')" input-mode="numeric" ltr :error="errs.initialRating" />
                  <QTextField id="rs-rd" v-model="N.initialRd.value" label="RD" input-mode="numeric" ltr :error="errs.initialRd" />
                  <QTextField id="rs-v" v-model="N.vol.value" :label="t('rsys.volatility')" input-mode="decimal" ltr :error="errs.vol" />
                  <QTextField id="rs-t" v-model="N.tau.value" label="τ" input-mode="decimal" ltr :error="errs.tau" />
                  <QTextField id="rs-pd" v-model="N.periodDays.value" :label="t('rsys.periodDays')" input-mode="numeric" ltr :error="errs.periodDays" />
                </template>
                <template v-else>
                  <QTextField id="rs-pp" v-model="f.placement" :label="t('rsys.placementPoints')" :hint="t('rsys.placementHint')" ltr :error="errs.placement" />
                  <QTextField id="rs-k" v-model="N.kill.value" :label="t('rsys.killPoints')" input-mode="numeric" ltr :error="errs.kill" />
                  <QTextField id="rs-src" v-model="f.source" :label="t('rsys.source')" :error="errs.source" />
                </template>
                <QTextField v-if="!revising" id="rs-in" v-model="N.inactivityDays.value" :label="t('rsys.inactivity')" input-mode="numeric" ltr :error="errs.inactivityDays" />
                <QTextField id="rs-w" v-model="N.weight.value" :label="t('rsys.weight')" input-mode="decimal" ltr :error="errs.weight" />
                <QTextField v-if="!revising" id="rs-rb" v-model="f.regionBasis" :label="t('rsys.regionBasis')" :error="errs.regionBasis" />
                <QTextField v-if="!revising" id="rs-el" v-model="f.eligibility" :label="t('rank.eligibility')" :error="errs.eligibility" />
              </div>
              <div class="k-row">
                <QButton type="submit" variant="primary" :loading="busy">{{ revising ? t('rsys.revise') : t('rsys.save') }}</QButton>
                <QButton v-if="revising" variant="ghost" @click="cancelRevise">{{ t('common.cancel') }}</QButton>
              </div>
            </form>
          </QCard>
        </QSection>

        <QSection id="declared" small :title="t('rsys.declaredQueue')">
          <QCard>
            <p v-if="!data.queue.length" class="p-rsys-muted">{{ t('rsys.queueEmpty') }}</p>
            <ul v-else class="p-rsys-rows">
              <li v-for="d in data.queue" :key="d._id">
                <span><bdi>{{ d.title }}</bdi> — <bdi>{{ d.eventName }}</bdi> (<NameOf :id="d.owner.ref" />)</span>
                <span class="k-row">
                  <QButton size="sm" variant="green" :disabled="busy" @click="act(() => esp05.reviewDeclared(d._id, 'verified', null))">{{ t('rsys.verify') }}</QButton>
                  <QButton size="sm" variant="secondary" :disabled="busy" @click="act(() => esp05.reviewDeclared(d._id, 'rejected', null))">{{ t('rsys.reject') }}</QButton>
                </span>
              </li>
            </ul>
          </QCard>
        </QSection>
      </template>
    </div>
    <QConfirmDialog
      :open="!!retiring" :require-reason="false" :title="t('rsys.retire')" :message="t('rsys.retireBody')" :confirm-label="t('rsys.retire')" :cancel-label="t('common.cancel')"
      @close="retiring = null" @confirm="() => { const s = retiring; retiring = null; if (s) act(() => esp05.retireSystem(s.id)); }"
    />
  </QContainer>
</template>

<style scoped>
.p-rsys { gap: var(--space-7); }
.p-rsys-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); }
.p-rsys-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-caption); display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; }
.p-rsys-log { margin: 0; padding-inline-start: var(--space-5); display: flex; flex-direction: column; gap: var(--space-1); font-size: var(--text-caption); }
.p-rsys-err { color: var(--danger-text); }
.p-rsys-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr)); gap: var(--space-4); }
.p-rsys-rows { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; }
.p-rsys-rows li { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); padding-block: var(--space-3); border-block-end: 1px solid var(--line); font-size: var(--text-sm); }
</style>
