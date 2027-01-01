<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { QAlert, QButton, QCard, QCheckbox, QCode, QConfirmDialog, QContainer, QDataState, QFacts, QFileUpload, QPageHeader, QScoreboard, QSelect, QStatusBadge, QTextField, QTimeline, fa, formatJalali, useToast } from '@esp/ui';
import type { ApiClientError } from '../api/client';
import { esp03 } from '../api/esp03';
import { esp04 as esp04Api, type RoomView, type SelectionView } from '../api/esp04';
import { esp05 as esp05Api } from '../api/esp05';
import { toClientError } from '../errors';
import { t } from '../i18n';
import { secondsLeft, watchChannels } from '../live';
import IntegrityReport from '../components/IntegrityReport.vue';
import { compact, fileProblem, intError, textError, toInt } from '../validators';
/**
 * ROOM-001..004, CFG-003/004, RUN-001..006: the match room. Spectators see the public part only (state, sides,
 * schedule, selection progress, safe timeline). The two sides and officials additionally get readiness, the server-timed
 * selection, chat, referee calls, lobby data on request (audited) and result entry; officials get the run controls.
 */
/** template alias (vue-tsc mis-types direct use of this import inside template arrow functions) */
const esp04: typeof esp04Api = esp04Api;
const route = useRoute();
const id = computed(() => String(route.params.id));
const token = computed(() => (typeof route.query['t'] === 'string' ? route.query['t'] : undefined));
const room = ref<RoomView | null>(null);
const sel = ref<SelectionView | null>(null);
const receivedAt = ref(Date.now());
const now = ref(Date.now());
const loading = ref(false);
const error = ref<ApiClientError | null>(null);
const failure = ref<ApiClientError | null>(null);
const notice = ref('');
const messages = ref<Array<{ _id: string; text: string; at: string; by: string }>>([]);
const lobby = ref<{ host: string; password: string } | null>(null);

async function load() {
  loading.value = !room.value;
  error.value = null;
  try {
    room.value = await esp04.room(id.value, token.value);
    receivedAt.value = Date.now();
    sel.value = await esp04.selection(id.value, token.value).catch(() => null);
    if (room.value.private) messages.value = (await esp04.messages(id.value)).items;
  } catch (e) {
    error.value = toClientError(e);
  } finally {
    loading.value = false;
  }
}
let stopWatch: (() => void) | null = null;
let clock: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  void load();
  stopWatch = watchChannels([`match:${id.value}`, `match:${id.value}:room`], () => void load());
  clock = setInterval(() => (now.value = Date.now()), 1000);
});
onBeforeUnmount(() => {
  stopWatch?.();
  clearInterval(clock);
});
watch(id, () => {
  stopWatch?.();
  lobby.value = null;
  void load();
  stopWatch = watchChannels([`match:${id.value}`, `match:${id.value}:room`], () => void load());
});

const busy = ref(false);
async function act(fn: () => Promise<unknown>, msg = '✓') {
  if (busy.value) return;
  busy.value = true;
  failure.value = null;
  notice.value = '';
  try {
    await fn();
    notice.value = msg;
    await load();
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}
// client-side mirror of the match contracts (operations.ts / integrity.ts): errors show after the first submit of each form
const tried = reactive<Record<string, boolean>>({});
type Build = () => Record<string, string | undefined>;
const shown = (key: string, build: Build) => (tried[key] ? compact(build()) : {});
function guard(key: string, build: Build, fn: () => Promise<unknown>, msg?: string) {
  tried[key] = true;
  if (busy.value || Object.keys(compact(build())).length) return;
  tried[key] = false;
  return act(fn, msg);
}
const EVIDENCE_TYPES = ['image/png', 'image/jpeg', 'application/pdf', 'video/mp4'];
const EVIDENCE_MAX = 25 * 1024 * 1024; // UPLOAD_MAX_BYTES_PRIVATE
const vResult: Build = () => {
  const fp = evidence.value ? fileProblem(evidence.value, EVIDENCE_TYPES, EVIDENCE_MAX) : null;
  // ResultsService.validate: the winner has the higher map count, and in a best-of-N exactly ceil(N/2) maps
  const a = toInt(result.a, 0, 1000), b = toInt(result.b, 0, 1000);
  const bestOf = pub.value?.config?.bestOf ?? priv.value?.config?.bestOf ?? null;
  const need = bestOf ? Math.ceil(bestOf / 2) : null;
  const consistency = a == null || b == null ? undefined
    : a === b || (a > b ? 0 : 1) !== Number(result.winnerSide) ? t('room.winnerMismatch')
    : need != null && Math.max(a, b) !== need ? t('room.bestOfMaps', { n: fa(need) }) : undefined;
  return {
    winnerSide: result.winnerSide === '0' || result.winnerSide === '1' ? consistency : t('fv.choose'),
    a: intError(result.a, 0, 1000), b: intError(result.b, 0, 1000),
    evidence: fp === 'type' ? t('fv.fileType') : fp === 'size' ? t('fv.fileSize') : undefined,
  };
};
const vContest: Build = () => ({ claim: textError(contestClaim.value, 10, 5000) });
const vPause: Build = () => ({ reason: runForm.reason.trim() ? textError(runForm.reason, 2, 300) : undefined });
const vDecision: Build = () => ({ reason: textError(runForm.reason, 5, 2000) });
const vLobby: Build = () => ({ host: textError(runForm.lobbyHost, 1, 200), password: textError(runForm.lobbyPassword, 4, 100) });
const vCall: Build = () => ({ reason: textError(callReason.value, 3, 500) });
const vChat: Build = () => ({ text: textError(chat.text, 1, 1000) });
const pub = computed(() => room.value?.public);
const priv = computed(() => room.value?.private ?? null);
const isSide = computed(() => (priv.value?.side ?? -1) >= 0);
const official = computed(() => !!priv.value?.official);
const countdown = computed(() => (pub.value && priv.value?.countdownTo ? secondsLeft(priv.value.countdownTo, pub.value.serverTime, receivedAt.value, now.value) : null));
const turnLeft = computed(() => (sel.value ? secondsLeft(sel.value.turnDeadline, sel.value.serverTime, receivedAt.value, now.value) : null));
const turn = computed(() => {
  if (!sel.value || sel.value.state === 'complete') return null;
  const [kind, side] = (sel.value.sequence[sel.value.step] ?? '').split(':');
  return { kind: kind!, side: side === undefined ? null : Number(side) };
});
const myTurn = computed(() => !!turn.value && (turn.value.side === priv.value?.side || (official.value && sel.value?.state === 'waiting_referee')));
const readySides = computed(() => new Set((priv.value?.ready ?? []).map((r) => r.side)));

// RUN-004: a side gives up by its own decision; officials record lateness, expulsion, a forfeit or a changed device
const surrendering = ref(false);
const CAN_SURRENDER = ['scheduled', 'awaiting_readiness', 'ready', 'pre_game_selection', 'live', 'paused'];
const pen = reactive({ type: 'delay', side: '0', principalId: '', reason: '' });
const vPen: Build = () => ({ principalId: pen.type === 'expel' && !pen.principalId ? t('fv.choose') : undefined, reason: textError(pen.reason, 5, pen.type === 'device_swap' ? 300 : 2000) });
const penPlayers = computed(() => (priv.value?.lineup?.[Number(pen.side)] ?? []).map((r) => ({ value: r.principalId, label: r.displayName })));
const PENALTIES = computed(() => ['delay', 'expel', 'forfeit', 'double_forfeit', 'device_swap'].map((k) => ({ value: k, label: t(`room.pen.${k}` as never) })));
const penalise = () => guard('pen', vPen, async () => {
  const side = Number(pen.side), reason = pen.reason.trim();
  if (pen.type === 'device_swap') await esp04.deviceSwap(id.value, side, reason);
  else await esp04.sanction(id.value, { type: pen.type, side: pen.type === 'double_forfeit' ? null : side, principalId: pen.type === 'expel' ? pen.principalId : null, reason });
  pen.reason = '';
});
type Version = { _id: string; version: number; calcVersion: string; createdAt: string; data: { final?: boolean; outcome?: unknown }; provenance: { reason: string | null } };
const history = ref<Version[] | null>(null);
async function loadHistory() {
  failure.value = null;
  try {
    history.value = (await esp05.resultHistory(id.value)).items as unknown as Version[];
  } catch (e) {
    failure.value = toClientError(e);
  }
}

const chat = reactive({ text: '', channel: 'private' as 'private' | 'officials' });
const callReason = ref('');
const result = reactive({ winnerSide: '0', a: '0', b: '0' });
const runForm = reactive({ pauseKind: 'technical' as 'tactical' | 'technical', reason: '', decision: 'continue', side: 0, lobbyHost: '', lobbyPassword: '' });
async function loadLobby() {
  failure.value = null;
  try {
    lobby.value = await esp04.lobby(id.value);
  } catch (e) {
    failure.value = toClientError(e);
  }
}
// ROOM-003: evidence is uploaded private to this match, then referenced by the submission
const evidence = ref<File | null>(null);
const submit = () => guard('result', vResult, async () => {
  const ids = evidence.value ? [(await esp03.uploadFile(evidence.value, { visibility: 'private', scopeType: 'match', scopeId: id.value, retentionClass: 'dispute_evidence' })).id] : [];
  await esp04.submitResult(id.value, { kind: 'win', winnerSide: Number(result.winnerSide), maps: [toInt(result.a)!, toInt(result.b)!] }, ids);
  evidence.value = null;
}, t('room.submitted'));
// RES-002 confirmation / contest and AWD-002 lineup presence
const esp05: typeof esp05Api = esp05Api;
const contestClaim = ref('');
const lineupSel = reactive<Record<number, string[]>>({});
const mySubmitted = computed(() => !!priv.value?.result?.submissions.some((x) => x.side === priv.value?.side && x.source !== 'integration'));
const otherSubmitted = computed(() => !!priv.value?.result?.submissions.some((x) => x.side !== priv.value?.side && x.source !== 'integration'));
function lineupOf(side: number): string[] {
  return (lineupSel[side] ??= (priv.value?.lineup?.[side] ?? []).filter((r) => r.present).map((r) => r.principalId));
}
const { push } = useToast();
watch(notice, (n) => { if (n) push({ tone: 'success', message: n === '✓' ? t('rv.done') : n, duration: 4000 }); });
watch(failure, (f) => { if (f) push({ tone: 'danger', message: f.message }); });
const title = computed(() => pub.value?.sides.map((s) => s.displayName).join(' — ') || t('match.title'));
const winnerName = (o: unknown) => {
  const x = o as { kind: string; winnerSide?: number };
  return x.kind === 'win' ? t('room.winner', { side: pub.value?.sides[x.winnerSide ?? -1]?.displayName ?? '' }) : x.kind;
};
const facts = computed(() => {
  const p = pub.value;
  if (!p) return [];
  const f: Array<{ label: string; value: string }> = [];
  if (p.slot) f.push({ label: t('room.round'), value: t('br.round', { n: fa(p.slot.round) }) + (p.slot.group ? ` · ${t('br.group', { g: p.slot.group })}` : '') });
  f.push({ label: t('match.scheduledAt'), value: (p.scheduledAt ? formatJalali(p.scheduledAt) : '—') + (p.estimated && p.scheduledAt ? ` (${t('br.estimated')})` : '') });
  if (p.config) f.push({ label: t('room.format'), value: `BO${fa(p.config.bestOf)} · ${p.config.mode} ${p.config.gameVersion}${p.config.override ? ` · ${p.config.override}` : ''}` });
  if (p.stationLabel) f.push({ label: t('room.station'), value: p.stationLabel });
  if (p.outcome) f.push({ label: t('room.result'), value: winnerName(p.outcome) });
  if (p.provisional) f.push({ label: t('room.result'), value: t('room.provisional') });
  return f;
});
const timeline = computed(() => (pub.value?.timeline ?? []).map((e, i) => ({ id: i, at: e.at, action: e.text })));
const stepAction = (i: number) => sel.value?.actions.find((a) => a.step === i);
const chatChannel = computed({ get: () => chat.channel as string, set: (v: string) => { chat.channel = v === 'officials' ? 'officials' : 'private'; } });
const pauseKind = computed({ get: () => runForm.pauseKind as string, set: (v: string) => { runForm.pauseKind = v === 'tactical' ? 'tactical' : 'technical'; } });
const sideOpts = computed(() => (pub.value?.sides ?? []).map((s, i) => ({ value: String(i), label: s.displayName })));
const DECISIONS = computed(() => ['continue', 'replay', 'restore', 'forfeit_match'].map((d) => ({ value: d, label: t(`room.dec.${d}` as never) })));
const toggleLineup = (si: number, pid: string, on: boolean | null) => {
  const cur = lineupOf(si);
  lineupSel[si] = on ? [...new Set([...cur, pid])] : cur.filter((x) => x !== pid);
};
</script>

<template>
  <QContainer>
    <QDataState v-if="!pub" page :state="error ? 'error' : 'loading'" :message="error?.code === 'NOT_FOUND' ? t('err.NOT_FOUND') : undefined" :error="error" skeleton="cards" @retry="load" />
    <div v-else class="k-stack p-room">
      <QPageHeader compact :eyebrow="t('room.eyebrow')" :breadcrumb="[{ label: t('shell.events'), href: '/events' }, ...(pub.stage ? [{ label: pub.stage.name, href: `/stages/${pub.stageId}` }] : []), { label: title }]">
        <template #title><bdi>{{ title }}</bdi></template>
        <template #badge><QStatusBadge :state="pub.state" /></template>
      </QPageHeader>
      <QAlert v-if="pub.publicNotice" tone="warning" icon="alert"><bdi>{{ pub.publicNotice }}</bdi></QAlert>

      <QScoreboard
        :home="{ name: pub.sides[0]?.displayName ?? t('room.tbd') }" :away="{ name: pub.sides[1]?.displayName ?? t('room.tbd') }"
        :state="pub.state as never" :time="pub.scheduledAt ? formatJalali(pub.scheduledAt, 'time') : undefined" :context="pub.stage?.name"
      />

      <div class="p-room-cols">
        <div class="k-stack">
          <!-- pre-game selection (public progress, private actions) -->
          <QCard v-if="sel" aria-live="polite">
            <div class="k-stack">
              <h2 class="h4 p-room-p">{{ t('room.selection') }}</h2>
              <ol class="p-room-steps">
                <li v-for="(tok, i) in sel.sequence" :key="i" :class="{ 'is-current': i === sel.step && sel.state !== 'complete' }">
                  <span class="p-room-muted">{{ t(`room.tok.${tok.split(':')[0]}` as never) }}{{ tok.includes(':') ? ` · ${pub.sides[Number(tok.split(':')[1])]?.displayName ?? ''}` : '' }}</span>
                  <strong v-if="stepAction(i)" class="q-ltr">{{ stepAction(i)!.value }}</strong>
                  <span v-if="stepAction(i)?.via === 'timeout'" class="p-room-muted"> ({{ t('room.byRule') }})</span>
                  <span v-if="stepAction(i)?.via === 'referee'" class="p-room-muted"> ({{ t('room.byReferee') }})</span>
                </li>
              </ol>
              <QAlert v-if="sel.state === 'waiting_referee'" tone="warning">{{ t('room.waitingReferee') }}</QAlert>
              <p v-else-if="turn && turnLeft !== null" role="timer" :aria-label="t('room.turnTimer')" class="p-room-timer">{{ t('room.turnLeft', { s: fa(turnLeft) }) }}</p>
              <div v-if="myTurn" class="k-row">
                <QButton v-for="o in sel.options" :key="o" variant="secondary" @click="act(() => esp04.act(id, sel!.step, o))">{{ o }}</QButton>
              </div>
            </div>
          </QCard>

          <!-- private area -->
          <QCard v-if="priv">
            <div class="k-stack">
              <h2 class="h4 p-room-p">{{ t('room.private') }}</h2>
              <QAlert v-if="priv.config?.undecided.length" tone="warning">{{ t('room.undecided') }}: <bdi class="q-ltr">{{ priv.config.undecided.join(', ') }}</bdi></QAlert>
              <p v-if="countdown !== null" role="timer" class="p-room-timer">{{ t('room.countdown', { s: fa(countdown) }) }}</p>
              <div class="k-row">
                <QButton v-if="isSide && pub.state === 'awaiting_readiness' && !readySides.has(priv.side)" icon="check" @click="act(() => esp04.ready(id))">{{ t('room.declareReady') }}</QButton>
              </div>

              <section v-if="priv.lineup && ['awaiting_readiness', 'ready', 'pre_game_selection', 'live', 'paused'].includes(pub.state)" class="k-stack p-room-block" aria-labelledby="lu-h">
                <h3 id="lu-h" class="p-room-h3">{{ t('room.lineup') }}</h3>
                <template v-for="(roster, si) in priv.lineup" :key="si">
                  <form v-if="roster" class="k-stack" novalidate @submit.prevent="act(() => esp05.lineup(id, si, lineupOf(si)), t('room.lineupSaved'))">
                    <fieldset class="p-room-set"><legend><bdi>{{ pub.sides[si]?.displayName }}</bdi></legend>
                      <QCheckbox v-for="r in roster" :key="r.principalId" :model-value="lineupOf(si).includes(r.principalId)" :label="r.displayName" @update:model-value="(v) => toggleLineup(si, r.principalId, v)" />
                    </fieldset>
                    <div><QButton type="submit" size="sm" variant="secondary">{{ t('room.saveLineup') }}</QButton></div>
                  </form>
                </template>
                <p class="p-room-muted">{{ t('room.lineupHint') }}</p>
              </section>

              <section v-if="priv.result && ['provisional', 'disputed'].includes(pub.state)" class="k-stack p-room-block" aria-labelledby="rc-h">
                <h3 id="rc-h" class="p-room-h3">{{ t('room.confirmTitle') }}</h3>
                <ul class="p-room-list"><li v-for="(x, i) in priv.result.submissions" :key="i">{{ x.side === null ? t('room.bySource', { s: x.source }) : pub.sides[x.side]?.displayName }} — {{ winnerName(x.outcome) }} · {{ formatJalali(x.at, 'time') }}</li></ul>
                <p v-if="priv.result.deadline" class="p-room-muted">{{ t('room.confirmBy') }} {{ formatJalali(priv.result.deadline) }} · {{ priv.result.policy === 'on_deadline' ? t('room.autoConfirm') : t('room.officialConfirms') }}</p>
                <QAlert v-if="priv.result.review" tone="warning">{{ t('room.integrationMismatch') }}</QAlert>
                <QAlert v-if="priv.openCaseId" tone="warning"><RouterLink :to="`/cases/${priv.openCaseId}`">{{ t('room.openCase') }}</RouterLink></QAlert>
                <div v-else-if="isSide && pub.state === 'provisional'" class="k-stack">
                  <div v-if="otherSubmitted"><QButton variant="green" @click="act(() => esp05.confirm(id), t('room.confirmed'))">{{ t('room.confirm') }}</QButton></div>
                  <form class="p-room-inline" novalidate @submit.prevent="guard('contest', vContest, async () => { const c = await esp05.contest(id, contestClaim.trim()); contestClaim = ''; return c; }, t('room.contested'))">
                    <QTextField id="rc-claim" v-model="contestClaim" :label="t('room.contestClaim')" multiline :rows="2" :max-length="5000" :error="shown('contest', vContest).claim" />
                    <QButton type="submit" variant="danger" icon="gavel" :loading="busy">{{ t('room.contest') }}</QButton>
                  </form>
                </div>
              </section>

              <form v-if="(isSide || official) && (['live', 'paused'].includes(pub.state) || (isSide && pub.state === 'provisional' && !mySubmitted && !priv.openCaseId)) && pub.kind === 'head_to_head'" class="k-stack p-room-block" novalidate @submit.prevent="submit">
                <h3 class="p-room-h3">{{ t('room.submitResult') }}</h3>
                <div class="p-room-grid k-fields">
                  <QSelect id="res-w" v-model="result.winnerSide" :label="t('room.winnerSide')" :options="sideOpts" :error="shown('result', vResult).winnerSide" />
                  <QTextField id="res-a" v-model="result.a" :label="pub.sides[0]?.displayName ?? 'A'" input-mode="numeric" ltr :error="shown('result', vResult).a" />
                  <QTextField id="res-b" v-model="result.b" :label="pub.sides[1]?.displayName ?? 'B'" input-mode="numeric" ltr :error="shown('result', vResult).b" />
                </div>
                <QFileUpload id="res-ev" :error="shown('result', vResult).evidence" :label="t('room.evidence')" :hint="t('reg.docPrivate')" accept="image/png,image/jpeg,application/pdf,video/mp4" :multiple="false" :files="evidence ? [{ name: evidence.name, size: evidence.size, scanState: 'pending' }] : []" @files="(fs) => (evidence = fs[0] ?? null)" />
                <div><QButton type="submit" :loading="busy">{{ t('room.submit') }}</QButton></div>
                <p class="p-room-muted">{{ t('room.resultHint') }}</p>
              </form>
              <div v-if="isSide && ['live', 'paused'].includes(pub.state)" class="k-row">
                <QButton size="sm" variant="secondary" icon="pause" @click="act(() => esp04.pause(id, { kind: 'tactical', side: null, reason: 'tactical' }))">{{ t('room.tactical') }}</QButton>
                <QButton size="sm" variant="secondary" icon="wifi-off" @click="act(() => esp04.disconnect(id, priv!.side))">{{ t('room.reportDisconnect') }}</QButton>
              </div>
              <div v-if="isSide && CAN_SURRENDER.includes(pub.state)"><QButton size="sm" variant="ghost" icon="flag" @click="surrendering = true">{{ t('room.surrender') }}</QButton></div>
            </div>
          </QCard>

          <!-- officials -->
          <QCard v-if="official">
            <div class="k-stack">
              <div class="p-room-head"><h2 class="h4 p-room-p">{{ t('room.officials') }}</h2><QStatusBadge :state="pub.state" /></div>
              <div class="k-row">
                <QButton v-if="pub.state === 'scheduled'" variant="secondary" @click="act(() => esp04.openReadiness(id))">{{ t('room.openReadiness') }}</QButton>
                <QButton v-if="pub.state === 'ready' && priv!.config?.vetoSequence.length && !sel" variant="secondary" @click="act(() => esp04.startSelection(id))">{{ t('room.startSelection') }}</QButton>
                <QButton v-if="['ready', 'pre_game_selection'].includes(pub.state)" icon="play" @click="act(() => esp04.run(id, 'start'))">{{ t('room.start') }}</QButton>
                <QButton v-if="pub.state === 'paused'" icon="play" @click="act(() => esp04.run(id, 'resume'))">{{ t('room.resume') }}</QButton>
                <QButton v-if="pub.state === 'provisional'" variant="green" @click="act(() => esp04.finalize(id))">{{ t('room.finalize') }}</QButton>
              </div>
              <form v-if="pub.state === 'live'" class="p-room-grid k-fields p-room-block" novalidate @submit.prevent="guard('pause', vPause, () => esp04.pause(id, { kind: runForm.pauseKind, side: null, reason: runForm.reason.trim() || 'official' }))">
                <QSelect id="rf-pk" v-model="pauseKind" :label="t('room.pauseKind')" :options="[{ value: 'technical', label: t('room.technical') }, { value: 'tactical', label: t('room.tactical') }]" />
                <QTextField id="rf-pr" v-model="runForm.reason" :label="t('evm.reason')" :max-length="300" :error="shown('pause', vPause).reason" />
                <div><QButton type="submit" size="sm" variant="secondary" icon="pause" :loading="busy">{{ t('room.pause') }}</QButton></div>
              </form>
              <form v-if="['live', 'paused'].includes(pub.state)" class="p-room-grid k-fields p-room-block" novalidate @submit.prevent="guard('decision', vDecision, () => esp04.decide(id, runForm.decision, runForm.reason.trim()))">
                <QSelect id="rf-d" v-model="runForm.decision" :label="t('room.decision')" :options="DECISIONS" />
                <QTextField id="rf-dr" v-model="runForm.reason" :label="t('evm.reason')" :max-length="2000" :error="shown('decision', vDecision).reason" />
                <div><QButton type="submit" size="sm" variant="secondary" :loading="busy">{{ t('room.record') }}</QButton></div>
              </form>
              <form v-if="CAN_SURRENDER.includes(pub.state)" class="p-room-grid k-fields p-room-block" novalidate @submit.prevent="penalise">
                <QSelect id="rf-pt" v-model="pen.type" :label="t('room.penalty')" :options="PENALTIES" />
                <QSelect v-if="pen.type !== 'double_forfeit'" id="rf-ps" v-model="pen.side" :label="t('room.penSide')" :options="sideOpts" />
                <QSelect v-if="pen.type === 'expel'" id="rf-pp" v-model="pen.principalId" :label="t('follow.player')" :options="penPlayers" :placeholder="t('name.pick')" :error="shown('pen', vPen).principalId" />
                <QTextField id="rf-px" v-model="pen.reason" :label="t('evm.reason')" :max-length="2000" :error="shown('pen', vPen).reason" />
                <div><QButton type="submit" size="sm" variant="danger" :loading="busy">{{ t('room.penRecord') }}</QButton></div>
              </form>
              <div class="k-stack p-room-block">
                <div><QButton size="sm" variant="ghost" icon="list" @click="loadHistory">{{ t('room.history') }}</QButton></div>
                <ul v-if="history" class="p-room-list">
                  <li v-for="h in history" :key="h._id">{{ t('res.version') }} {{ fa(h.version) }} · {{ h.data.final ? t('room.histFinal') : t('room.provisional') }}<template v-if="h.data.outcome"> · {{ winnerName(h.data.outcome) }}</template> · {{ formatJalali(h.createdAt) }}<template v-if="h.provenance.reason"> — <bdi>{{ h.provenance.reason }}</bdi></template></li>
                  <li v-if="!history.length">{{ t('room.histNone') }}</li>
                </ul>
              </div>
              <form class="p-room-grid k-fields p-room-block" novalidate @submit.prevent="guard('lobby', vLobby, () => esp04.setLobby(id, runForm.lobbyHost.trim(), runForm.lobbyPassword.trim()))">
                <QTextField id="rf-lh" v-model="runForm.lobbyHost" :label="t('match.lobbyHost')" ltr :max-length="200" :error="shown('lobby', vLobby).host" />
                <QTextField id="rf-lp" v-model="runForm.lobbyPassword" :label="t('match.lobbyPassword')" ltr :max-length="100" :error="shown('lobby', vLobby).password" />
                <div><QButton type="submit" size="sm" variant="secondary" :loading="busy">{{ t('room.setLobby') }}</QButton></div>
              </form>
            </div>
          </QCard>

          <QCard>
            <div class="k-stack">
              <h2 class="h4 p-room-p">{{ t('room.rosters') }}</h2>
              <div class="p-room-lineup">
                <div v-for="(s, i) in pub.sides" :key="i" class="k-stack">
                  <strong><bdi>{{ s.displayName }}</bdi> <QStatusBadge v-if="readySides.has(i)" state="ready" /></strong>
                  <ul class="p-room-list"><li v-for="r in s.roster" :key="r.displayName"><bdi>{{ r.displayName }}</bdi> <span class="p-room-muted">{{ t(`role.${r.role}` as never) }}</span></li></ul>
                </div>
              </div>
            </div>
          </QCard>

          <QCard>
            <div class="k-stack">
              <h2 class="h4 p-room-p">{{ t('room.timeline') }}</h2>
              <QTimeline compact :items="timeline" time-format="time" empty-text="—" />
            </div>
          </QCard>
        </div>

        <aside class="k-stack">
          <QCard>
            <div class="k-stack">
              <h2 class="h4 p-room-p">{{ t('room.about') }}</h2>
              <QFacts variant="list" dense :items="facts" />
            </div>
          </QCard>
          <template v-if="priv">
            <QCard>
              <div class="k-stack">
                <h2 class="h4 p-room-p">{{ t('room.lobbyTitle') }}</h2>
                <div v-if="lobby" class="k-stack" role="status">
                  <span class="p-room-muted">{{ t('match.lobbyHost') }}</span><QCode copy>{{ lobby.host }}</QCode>
                  <span class="p-room-muted">{{ t('match.lobbyPassword') }}</span><QCode copy>{{ lobby.password }}</QCode>
                </div>
                <div v-else-if="priv.lobbyAvailable"><QButton variant="secondary" icon="eye" @click="loadLobby">{{ t('match.lobbyLoad') }}</QButton></div>
                <p class="p-room-muted">{{ t('match.lobbyHint') }}</p>
              </div>
            </QCard>
            <QCard>
              <div class="k-stack">
                <h2 class="h4 p-room-p">{{ t('room.callReferee') }}</h2>
                <form v-if="isSide" class="k-stack" novalidate @submit.prevent="guard('call', vCall, async () => { await esp04.callReferee(id, callReason.trim()); callReason = ''; }, t('room.called'))">
                  <QTextField id="call-r" v-model="callReason" :label="t('evm.reason')" :max-length="500" :error="shown('call', vCall).reason" />
                  <div><QButton type="submit" size="sm" variant="secondary" icon="bell" :loading="busy">{{ t('room.call') }}</QButton></div>
                </form>
                <ul v-if="priv.calls.length" class="p-room-list">
                  <li v-for="c in priv.calls" :key="c._id"><bdi>{{ c.reason }}</bdi> <QStatusBadge :state="c.state" />
                    <QButton v-if="official && c.state !== 'closed'" size="sm" variant="ghost" @click="act(() => esp04.updateCall(c._id, 'closed'))">{{ t('room.closeCall') }}</QButton></li>
                </ul>
              </div>
            </QCard>
            <QCard>
              <div class="k-stack">
                <details class="p-room-more"><summary>{{ t('ir.title') }}</summary><IntegrityReport :event-id="pub.eventId" :match-id="id" evidence /></details>
                <h2 class="h4 p-room-p">{{ t('room.chat') }} ({{ fa(messages.length) }})</h2>
                <ul class="p-room-chat" aria-live="polite"><li v-for="m in messages" :key="m._id"><span class="p-room-muted">{{ formatJalali(m.at, 'time') }}</span> <bdi>{{ m.text }}</bdi></li></ul>
                <form class="k-stack" novalidate @submit.prevent="guard('chat', vChat, async () => { await esp04.send(id, chat.text.trim(), chat.channel); chat.text = ''; }, '')">
                  <QTextField id="chat-text" v-model="chat.text" :label="t('room.message')" hide-label :placeholder="t('room.message')" :max-length="1000" :error="shown('chat', vChat).text" />
                  <div class="p-room-inline">
                    <QSelect id="chat-ch" v-model="chatChannel" :label="t('room.channel')" hide-label :options="[{ value: 'private', label: t('room.toAll') }, { value: 'officials', label: t('room.toOfficials') }]" />
                    <QButton type="submit" size="sm" icon="send" :loading="busy">{{ t('room.send') }}</QButton>
                  </div>
                </form>
              </div>
            </QCard>
          </template>
          <QCard v-else>
            <div class="k-stack">
              <h2 class="h4 p-room-p">{{ t('room.privateGuest') }}</h2>
              <p class="p-room-muted">{{ t('room.privateGuestBody') }}</p>
            </div>
          </QCard>
        </aside>
      </div>
    </div>
    <QConfirmDialog
      :open="surrendering" require-reason :min-reason-length="2" :reason-label="t('evm.reason')" :title="t('room.surrender')" :message="t('room.surrenderBody')"
      :confirm-label="t('room.surrender')" :cancel-label="t('common.cancel')" @close="surrendering = false" @confirm="(r) => { surrendering = false; act(() => esp04.surrender(id, r.trim().slice(0, 300))); }"
    />
  </QContainer>
</template>

<style scoped>
.p-room-cols { display: grid; grid-template-columns: var(--col-7) minmax(0, 1fr); gap: var(--grid-gutter); align-items: start; }
@media (max-width: 1200px) { .p-room-cols { grid-template-columns: 1fr; } }
.p-room-p { margin: 0; }
.p-room-h3 { margin: 0; font-size: var(--text-md); font-weight: 800; }
.p-room-head { display: flex; justify-content: space-between; align-items: center; gap: var(--space-3); }
.p-room-block { padding-block-start: var(--space-4); border-block-start: 1px solid var(--line); }
.p-room-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr)); gap: var(--space-3); }
.p-room-inline { display: flex; flex-wrap: wrap; gap: var(--space-3); align-items: end; }
.p-room-inline > :first-child { flex: 1 1 200px; }
.p-room-list { margin: 0; padding-inline-start: var(--space-5); display: grid; gap: var(--space-1); }
.p-room-steps { margin: 0; padding-inline-start: var(--space-5); display: grid; gap: var(--space-1); }
.p-room-steps .is-current { font-weight: 800; color: var(--green-text); }
.p-room-timer { margin: 0; font-weight: 800; font-size: var(--text-lg); }
.p-room-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-caption); }
.p-room-set { margin: 0; padding: var(--space-3) var(--space-4); border: 1px solid var(--line); border-radius: var(--radius-md); display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-5); }
.p-room-set legend { padding-inline: var(--space-2); font-weight: 800; }
.p-room-lineup { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: var(--space-4); }
.p-room-more summary { cursor: pointer; font-weight: 800; margin-block-end: var(--space-3); }
.p-room-chat { list-style: none; padding: 0; margin: 0; max-block-size: 16rem; overflow-y: auto; display: grid; gap: var(--space-1); }
</style>
