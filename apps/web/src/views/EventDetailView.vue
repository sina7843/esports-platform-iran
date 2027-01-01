<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  QAlert, QButton, QCard, QCheckbox, QContainer, QDataState, QDisciplineCard, QEventHeader, QFileUpload, QSection, QSelect, QTextField,
  EVENT_STATUS, fa, formatJalali, num, statusBadge, toman,
} from '@esp/ui';
import type { ApiClientError } from '../api/client';
import { esp02, type MyTeam, type TeamMember } from '../api/esp02';
import { esp03, type PublicDiscipline } from '../api/esp03';
import EventResultsPanel from '../components/EventResultsPanel.vue';
import { toClientError } from '../errors';
import { t, type MessageKey } from '../i18n';
import { session } from '../session';
import { useDataState } from '../useDataState';
import { useLoad } from '../useLoad';
import { startPayment } from '../payment';
import { clean, compact, fileProblem, intError, textError, toInt } from '../validators';

/** EVT-001..008, REG-001..004: public event page, terms, capacity, prizes (never shown as guaranteed) and registration. */
const route = useRoute();
const router = useRouter();
const id = computed(() => String(route.params.id));
const token = computed(() => (typeof route.query['t'] === 'string' ? route.query['t'] : undefined));
const { data, loading, error, load } = useLoad(() => esp03.event(id.value, token.value));
watch(id, () => void load());
// link-only and private events must not be indexed (EVT-003)
watch(data, (d) => {
  let m = document.querySelector('meta[name="robots"]');
  if (!m) {
    m = document.createElement('meta');
    m.setAttribute('name', 'robots');
    document.head.appendChild(m);
  }
  m.setAttribute('content', d?.event.robots === 'noindex' ? 'noindex, nofollow' : 'index, follow');
});


const teams = ref<MyTeam[] | null>(null); // null until loaded
const form = reactive<{ open: string | null; teamId: string; entryCode: string; accept: boolean; answers: Record<string, string | number | boolean>; files: Record<string, string> }>({ open: null, teamId: '', entryCode: '', accept: false, answers: {}, files: {} });
// REG-001/ROS-002: the team's staff picks who plays this event; every picked member confirms after registration
type RosterRole = 'starter' | 'substitute' | 'coach' | 'manager';
const DEFAULT_ROLE: Record<string, RosterRole> = { captain: 'starter', player: 'starter', substitute: 'substitute' };
const members = ref<TeamMember[]>([]);
const membersBusy = ref(false);
const rosterRoles = reactive<Record<string, string>>({});
watch(() => form.teamId, async (teamId) => {
  members.value = [];
  for (const k of Object.keys(rosterRoles)) delete rosterRoles[k];
  membersBusy.value = !!teamId;
  if (!teamId) return;
  try {
    const { items } = await esp02.teamMembers(teamId);
    if (form.teamId !== teamId) return; // another team was chosen meanwhile
    for (const m of items) rosterRoles[m.principalId] = DEFAULT_ROLE[m.role] ?? '';
    members.value = items;
  } catch (e) {
    if (form.teamId === teamId) failure.value = toClientError(e);
  } finally {
    if (form.teamId === teamId) membersBusy.value = false;
  }
});
const roster = computed(() => members.value.flatMap((m) => {
  const role = rosterRoles[m.principalId];
  return role ? [{ principalId: m.principalId, role: role as RosterRole }] : [];
}));
const rosterCount = (role: RosterRole) => roster.value.filter((m) => m.role === role).length;
const rosterRoleOptions = computed(() => [
  { value: '', label: t('ed.rosterOut') }, { value: 'starter', label: t('role.player') }, { value: 'substitute', label: t('role.substitute') },
  { value: 'coach', label: t('role.coach') }, { value: 'manager', label: t('role.manager') },
]);
/** Limits come from the frozen rules; the server checks them again (REG-002). */
function rosterError(d: PublicDiscipline): string | undefined {
  const rule = (key: string, otherwise: number) => {
    const v = d.rules?.clauses.find((c) => c.key === key)?.value;
    return typeof v === 'number' ? v : otherwise;
  };
  const min = Math.max(1, rule('roster.min', 1));
  const max = rule('roster.max', 30); // RegistrationCreateSchema: at most 30 people
  const maxSubs = rule('roster.substitutes', 30);
  if (rosterCount('starter') < min) return t('ed.rosterMin', { n: num(min) });
  if (rosterCount('starter') > max) return t('ed.rosterMax', { n: num(max) });
  if (rosterCount('substitute') > maxSubs) return t('ed.rosterSubs', { n: num(maxSubs) });
  return undefined;
}
const uploading = ref('');
// REG-001/008: documents are uploaded private to this event's scope, scanned, and readable only by authorized staff
const DOC_TYPES = ['application/pdf', 'image/png', 'image/jpeg'];
const DOC_MAX = 25 * 1024 * 1024; // matches the API's private upload limit
const docErr = reactive<Record<string, string>>({});
async function uploadDocument(key: string, retentionClass: string, files: File[]) {
  const file = files[0];
  if (!file || !data.value || uploading.value) return;
  const fp = fileProblem(file, DOC_TYPES, DOC_MAX);
  if (fp) { docErr[key] = fp === 'type' ? t('fv.fileType') : t('fv.fileSize'); return; }
  delete docErr[key];
  failure.value = null;
  uploading.value = key;
  try {
    form.files[key] = (await esp03.uploadFile(file, { visibility: 'private', scopeType: 'event', scopeId: data.value.event.id, retentionClass })).id;
  } catch (err) {
    failure.value = toClientError(err);
  } finally {
    uploading.value = '';
  }
}
const failure = ref<ApiClientError | null>(null);
/** Why the server refused the entry, per person (REG-002); an unknown reason keeps the server's text. */
const ISSUES = ['not_member', 'inactive_account', 'suspended', 'multi_registration', 'game_identity', 'region'];
const issues = computed(() => {
  const list = (failure.value?.details as { issues?: Array<{ code: string; message: string; needsReview?: boolean }> } | null | undefined)?.issues;
  if (!Array.isArray(list)) return [];
  return list.filter((i) => !i.needsReview).map((i) => {
    const name = members.value.find((m) => i.message.startsWith(`${m.principalId} `))?.displayName ?? session.me?.principal.displayName ?? '';
    return ISSUES.includes(i.code) ? t(`ed.issue.${i.code}` as MessageKey, { name }) : i.message;
  });
});
const busy = ref(false);
const done = ref<{ trackingCode: string; state: string; regId: string } | null>(null);

async function openForm(d: PublicDiscipline) {
  failure.value = null;
  done.value = null;
  Object.assign(form, { open: d.id, teamId: '', entryCode: '', accept: false, files: {}, answers: Object.fromEntries(d.formFields.map((f) => [f.key, f.type === 'checkbox' ? false : ''])) });
  if (d.participantKind === 'team' && session.me) {
    teams.value = null;
    try {
      // the server refuses a team of another game
      teams.value = (await esp02.myTeams()).items.filter((x) => ['owner', 'captain', 'manager'].includes(x.role) && (!x.gameId || x.gameId === d.gameId || x.gameId === 'unassigned'));
    } catch (e) {
      failure.value = toClientError(e);
    }
  }
}

// RegistrationCreateSchema + the discipline's form definition: required answers, text ≤ 2000, numbers numeric,
// select one of its options, entry code ≤ 40, team chosen for team entries, every required document uploaded
const regTried = ref(false);
const regErrs = (d: PublicDiscipline) => {
  if (!regTried.value) return {} as Record<string, string>;
  const e: Record<string, string | undefined> = {};
  for (const f of d.formFields) {
    const v = form.answers[f.key];
    if (f.type === 'checkbox') { if (f.required && v !== true) e[f.key] = t('fv.required'); continue; }
    const s = clean(String(v ?? ''));
    if (!s) { if (f.required) e[f.key] = t('fv.required'); continue; }
    if (f.type === 'number') e[f.key] = Number.isFinite(Number(s)) ? undefined : t('fv.int');
    else if (f.type === 'select') e[f.key] = (f.options ?? []).includes(s) ? undefined : t('fv.choose');
    else e[f.key] = textError(s, 0, 2000);
  }
  if (d.participantKind === 'team') {
    if (!form.teamId) e['teamId'] = t('fv.choose');
    else e['roster'] = rosterError(d);
  }
  e['entryCode'] = textError(form.entryCode, 0, 40);
  for (const doc of d.requiredDocuments) if (!form.files[doc.key]) e[`doc.${doc.key}`] = docErr[doc.key] ?? t('fv.required');
  if (!form.accept) e['accept'] = t('fv.required');
  return compact(e);
};
function answersFor(d: PublicDiscipline): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const f of d.formFields) {
    const v = form.answers[f.key];
    if (f.type === 'checkbox') { out[f.key] = v === true; continue; }
    const s = clean(String(v ?? ''));
    if (s) out[f.key] = f.type === 'number' ? Number(s) : s;
  }
  return out;
}
async function register(d: PublicDiscipline) {
  regTried.value = true;
  if (busy.value || !d.rules || Object.keys(regErrs(d)).length) return;
  busy.value = true;
  failure.value = null;
  try {
    const reg = await esp03.register(d.id, { ...(d.participantKind === 'team' ? { teamId: form.teamId, roster: roster.value } : { teamId: null }), entryCode: form.entryCode.trim() || null, formAnswers: answersFor(d), documentFileIds: form.files, acceptRulesHash: d.rules.hash });
    done.value = { trackingCode: reg.trackingCode, state: reg.state, regId: reg.id };
    form.open = null;
    regTried.value = false;
    // paid entry: go straight to the gateway; capacity is held only until the payment window ends (REG-008)
    if (reg.state === 'awaiting_payment' && reg.orderId) await startPayment(reg.orderId);
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}

const ticketQty = ref('1');
const ticketTried = ref(false);
const ticketBusy = ref(false);
const ticketErr = computed(() => (ticketTried.value ? intError(ticketQty.value, 1, 10) : undefined)); // TicketCreateSchema: 1–10
async function buyTicket() {
  ticketTried.value = true;
  if (!data.value || ticketBusy.value || ticketErr.value) return;
  ticketBusy.value = true;
  failure.value = null;
  try {
    const { orderId } = await esp03.buyTickets(data.value.event.id, toInt(ticketQty.value, 1, 10)!);
    await startPayment(orderId);
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    ticketBusy.value = false;
  }
}

const ds = useDataState({ loading: computed(() => loading.value && !data.value), error });
const status = computed(() => statusBadge(EVENT_STATUS, data.value?.event.state));
const facts = computed(() => {
  const e = data.value?.event;
  if (!e) return [];
  return [
    { label: t('ed.start'), value: formatJalali(e.startsAt, 'datetime', { timeZone: e.timeZone }) },
    { label: t('ed.end'), value: formatJalali(e.endsAt, 'datetime', { timeZone: e.timeZone }) },
    { label: t('ed.tz'), value: e.timeZone, ltr: true },
    { label: t('ed.presence'), value: t(`reg.presence.${e.presence}` as MessageKey) },
    ...(e.contact ? [{ label: t('ed.contact'), value: e.contact }] : []),
  ];
});
const badges = computed(() => {
  const b = data.value?.badges;
  if (!b) return [];
  return [
    ...(b.rated ? [{ label: t('reg.badge.rated'), tone: 'info' as const, icon: 'chart' as const }] : []),
    ...(b.organizerVerified ? [{ label: t('reg.badge.organizer'), tone: 'success' as const, icon: 'shield' as const }] : []),
    ...(b.affiliation ? [{ label: `${t(`evm.aff.${b.affiliation.kind}` as MessageKey)}: ${b.affiliation.body}`, tone: 'neutral' as const }] : []),
  ];
});
const tq = computed(() => (token.value ? `?t=${token.value}` : ''));
const stages = (d: PublicDiscipline) => d.stages.map((x) => ({ id: x.id, name: x.name, format: x.format, state: x.state, href: `/stages/${encodeURIComponent(x.id)}${tq.value}` }));
const answer = (k: string) => computed({ get: () => String(form.answers[k] ?? ''), set: (v: string) => { form.answers[k] = v; } });
const isOpen = (d: PublicDiscipline) => data.value?.event.state === 'registration_open' && !!d.rules;
function login() {
  void router.push({ name: 'login', query: { redirect: route.fullPath } });
}
</script>

<template>
  <QContainer>
    <QDataState v-if="ds.state.value !== 'content' || !data" page v-bind="ds.props.value" @retry="load" />
    <div v-else class="k-stack p-event">
      <QEventHeader
        :title="data.event.name" :cover="data.event.posterUrl ?? undefined" :status="(data.event.state === 'active' ? 'live' : data.event.state) as never" :status-label="status.label"
        :verified="data.badges.organizerVerified" :badges="badges.map((b) => b.label)" :starts-at="data.event.startsAt ?? undefined" :ends-at="data.event.endsAt ?? undefined"
        :time-zone="data.event.timeZone" :presence="data.event.presence as never" :facts="facts" :note="data.badges.organizerVerified || data.badges.affiliation ? t('reg.badgeNote') : undefined"
      />
      <div class="p-event-links">
        <QButton v-if="data.event.presence !== 'online' || ['active', 'paused', 'finished'].includes(data.event.state)" variant="primary" icon="broadcast" :href="`/events/${data.event.id}/live${tq}`">{{ t('ed.live') }}</QButton>
        <QButton v-if="data.event.presence !== 'online'" variant="secondary" icon="monitor" :href="`/events/${data.event.id}/hall${tq}`">{{ t('ed.hall') }}</QButton>
        <QButton v-if="session.me && data.event.presence !== 'online'" variant="ghost" icon="qr" :href="`/events/${data.event.id}/my-qr`">{{ t('ed.pass') }}</QButton>
      </div>

      <QAlert v-if="failure" tone="danger">
        <template v-if="issues.length">{{ t('ed.notEligible') }}<ul class="p-event-issues"><li v-for="i in issues" :key="i" dir="auto">{{ i }}</li></ul></template>
        <template v-else>{{ failure.message }}</template>
      </QAlert>
      <QAlert v-if="done" tone="success" :title="t('ed.registered')" :actions="[{ label: t('reg.mine'), href: '/account/registrations' }]">
        {{ t('reg.created', { code: done.trackingCode }) }} — {{ t(`reg.next.${done.state}` as MessageKey) }}
      </QAlert>

      <div class="p-event-grid">
        <div class="p-event-main">
          <QSection v-if="data.event.description" id="about" small :title="t('ed.about')">
            <p class="p-event-desc" dir="auto">{{ data.event.description }}</p>
          </QSection>

          <QSection id="disciplines" small :title="t('ed.disciplines')">
            <p v-if="data.disciplines.length === 0" class="p-event-muted">{{ t('events.noDisciplines') }}</p>
            <QDisciplineCard
              v-for="d in data.disciplines" :key="d.id" :name="d.name" :platform="d.platform" :mode="d.mode" :game-version="d.gameVersion"
              :participant-kind="d.participantKind" :capacity="d.capacity" :remaining="d.remaining" :waitlisted="d.waitlisted || undefined" :fee-rial="d.feeRial"
              :opens-at="d.registrationOpensAt ?? undefined" :closes-at="d.registrationClosesAt ?? undefined" :late-until="d.lateRegistrationUntil ?? undefined"
              :withdraw-by="d.withdrawalDeadline ?? undefined" :rules="d.rules ? { label: d.rules.label, version: d.rules.version, href: `/rules/${d.rules.packageId}` } : undefined"
              :stages="stages(d)"
            >
              <template v-if="isOpen(d)">
                <QButton v-if="!session.me" variant="primary" @click="login">{{ t('reg.loginToRegister') }}</QButton>
                <QButton v-else-if="form.open !== d.id" variant="primary" @click="openForm(d)">{{ d.remaining > 0 ? t('reg.register') : t('reg.joinWaitlist') }}</QButton>
                <form v-else class="p-event-form" novalidate @submit.prevent="register(d)">
                  <QSelect
                    v-if="d.participantKind === 'team'" :id="`rg-team-${d.id}`" v-model="form.teamId" :label="t('reg.team')" required :error="regErrs(d)['teamId']"
                    :options="(teams ?? []).map((tm) => ({ value: tm.teamId, label: `${tm.name} (${tm.tag})` }))" :hint="teams?.length === 0 ? t('ed.noTeam') : undefined"
                  />
                  <fieldset v-if="d.participantKind === 'team' && form.teamId" class="p-event-roster" :aria-busy="membersBusy" :aria-describedby="`rg-roster-hint-${d.id}`">
                    <legend>{{ t('ed.roster') }}</legend>
                    <p :id="`rg-roster-hint-${d.id}`" class="p-event-muted">{{ t('ed.rosterHint') }}</p>
                    <QSelect
                      v-for="m in members" :id="`rg-roster-${d.id}-${m.principalId}`" :key="m.principalId" :label="m.displayName" :options="rosterRoleOptions"
                      :model-value="rosterRoles[m.principalId] ?? ''" @update:model-value="(v) => (rosterRoles[m.principalId] = v ?? '')"
                    />
                    <p v-if="members.length" class="p-event-muted" role="status">{{ t('ed.rosterCount', { n: num(rosterCount('starter')), s: num(rosterCount('substitute')) }) }}</p>
                    <p v-if="!membersBusy && regErrs(d)['roster']" class="q-form-field__error" role="alert">{{ regErrs(d)['roster'] }}</p>
                  </fieldset>
                  <template v-for="f in d.formFields" :key="f.key">
                    <QSelect v-if="f.type === 'select'" :id="`rg-${d.id}-${f.key}`" v-model="answer(f.key).value" :label="f.label" :required="f.required" :options="(f.options ?? []).map((o) => ({ value: o, label: o }))" :error="regErrs(d)[f.key]" />
                    <template v-else-if="f.type === 'checkbox'">
                      <QCheckbox :model-value="!!form.answers[f.key]" :label="f.label" @update:model-value="(v) => (form.answers[f.key] = !!v)" />
                      <p v-if="regErrs(d)[f.key]" class="q-form-field__error" role="alert">{{ regErrs(d)[f.key] }}</p>
                    </template>
                    <QTextField v-else :id="`rg-${d.id}-${f.key}`" v-model="answer(f.key).value" :label="f.label" :required="f.required" :input-mode="f.type === 'number' ? 'decimal' : undefined" :ltr="f.type === 'number'" :max-length="2000" :error="regErrs(d)[f.key]" />
                  </template>
                  <QFileUpload
                    v-for="doc in d.requiredDocuments" :id="`rg-doc-${d.id}-${doc.key}`" :key="doc.key" :label="doc.label" :hint="form.files[doc.key] ? t('reg.docUploaded') : t('reg.docPrivate')" required
                    accept="application/pdf,image/png,image/jpeg" :disabled="uploading === doc.key" :error="regErrs(d)[`doc.${doc.key}`] ?? docErr[doc.key]" @files="(fs) => uploadDocument(doc.key, doc.retentionClass, fs)"
                  />
                  <QTextField :id="`rg-code-${d.id}`" v-model="form.entryCode" :label="t('reg.entryCode')" :hint="t('reg.entryCodeHint')" ltr :max-length="40" :error="regErrs(d)['entryCode']" />
                  <QCheckbox v-model="form.accept" :label="t('reg.accept', { v: d.rules!.version })" required />
                  <p v-if="regErrs(d)['accept']" class="q-form-field__error" role="alert">{{ regErrs(d)['accept'] }}</p>
                  <p v-if="d.feeRial > 0" class="p-event-muted">{{ t('reg.payNote') }} · {{ toman(d.feeRial) }}</p>
                  <div class="k-row">
                    <QButton
                      type="submit" variant="primary" :loading="busy"
                      :disabled="!!uploading || membersBusy || !form.accept || (d.participantKind === 'team' && !form.teamId) || d.requiredDocuments.some((x) => !form.files[x.key])"
                    >{{ d.feeRial > 0 ? t('reg.registerAndPay') : t('reg.register') }}</QButton>
                    <QButton variant="secondary" @click="form.open = null">{{ t('ed.cancel') }}</QButton>
                  </div>
                </form>
              </template>
              <p v-else-if="!d.rules" class="p-event-muted">{{ t('reg.noRules') }}</p>
            </QDisciplineCard>
          </QSection>

          <QSection v-if="['active', 'paused', 'finished', 'closed', 'archived'].includes(data.event.state)" id="results" small :title="t('ed.results')">
            <EventResultsPanel :event-id="data.event.id" :token="token" :state="data.event.state" />
          </QSection>
        </div>

        <aside class="p-event-side">
          <QCard v-if="data.prizes.length">
            <div class="k-stack">
              <h2 class="h4 p-event-h">{{ t('ed.prizes') }}</h2>
              <QAlert tone="info">{{ t('reg.prizesNotGuaranteed') }}</QAlert>
              <ul class="p-event-list">
                <li v-for="p in data.prizes" :key="p.id">
                  <strong><bdi>{{ p.title }}</bdi></strong>
                  <span>{{ p.kind === 'cash' ? toman(p.amountRial) : t('reg.nonCash') }}</span>
                  <small>{{ t('reg.responsible') }}: {{ t(`reg.resp.${p.responsible}` as MessageKey) }}</small>
                </li>
              </ul>
            </div>
          </QCard>
          <QCard>
            <div class="k-stack">
              <h2 class="h4 p-event-h">{{ t('ed.terms') }}</h2>
              <template v-if="data.event.refundPolicy">
                <h3 class="p-event-sub">{{ t('reg.refundPolicy') }}</h3>
                <ul class="p-event-list p-event-bullets">
                  <li>{{ t('reg.refundBefore', { p: fa(data.event.refundPolicy.beforeDeadlinePercent) }) }}</li>
                  <li>{{ t('reg.refundAfter', { p: fa(data.event.refundPolicy.afterDeadlinePercent) }) }}</li>
                  <li>{{ t('reg.refundCancel', { p: fa(data.event.refundPolicy.onEventCancelPercent) }) }}</li>
                  <li>{{ t('reg.refundDq', { p: fa(data.event.refundPolicy.onDisqualificationPercent) }) }}</li>
                </ul>
                <p class="p-event-muted" dir="auto">{{ data.event.refundPolicy.text }}</p>
              </template>
              <p v-if="data.event.cancellationTerms" class="p-event-muted" dir="auto"><strong>{{ t('reg.cancelTerms') }}:</strong> {{ data.event.cancellationTerms }}</p>
              <p v-if="data.event.disputeTerms" class="p-event-muted" dir="auto"><strong>{{ t('reg.disputeTerms') }}:</strong> {{ data.event.disputeTerms }}</p>
            </div>
          </QCard>
          <QCard v-if="data.sponsors.length">
            <div class="k-stack">
              <h2 class="h4 p-event-h">{{ t('ed.sponsors') }}</h2>
              <p v-for="s in data.sponsors" :key="s.id" class="p-event-muted"><strong>{{ t(`reg.label.${s.label}` as MessageKey) }}</strong> <bdi>{{ s.sponsorName }}</bdi></p>
            </div>
          </QCard>
          <QCard v-if="session.me && ['published', 'registration_open', 'registration_closed', 'ready'].includes(data.event.state)">
            <form class="k-stack" novalidate @submit.prevent="buyTicket">
              <h2 class="h4 p-event-h">{{ t('reg.tickets') }}</h2>
              <QTextField id="tk-q" v-model="ticketQty" :label="t('reg.quantity')" input-mode="numeric" ltr :error="ticketErr" />
              <div><QButton type="submit" variant="green" icon="ticket" :loading="ticketBusy">{{ t('reg.buyTicket') }}</QButton></div>
            </form>
          </QCard>
        </aside>
      </div>
    </div>
  </QContainer>
</template>

<style scoped>
.p-event { gap: var(--space-6); }
.p-event-h { margin: 0; }
.p-event-sub { margin: 0; font-size: var(--text-sm); font-weight: 800; }
.p-event-links { display: flex; flex-wrap: wrap; gap: var(--space-3); }
.p-event-grid { display: grid; grid-template-columns: var(--col-8) minmax(0, 1fr); gap: var(--grid-gutter); align-items: start; }
.p-event-main, .p-event-side { display: flex; flex-direction: column; gap: var(--space-6); min-width: 0; }
.p-event-desc { margin: 0; font-size: var(--text-md); line-height: 30px; color: var(--ink-muted); white-space: pre-line; }
.p-event-muted { margin: 0; font-size: var(--text-sm); line-height: 24px; color: var(--ink-muted); }
.p-event-form { display: flex; flex-direction: column; gap: var(--space-4); inline-size: 100%; }
.p-event-list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--space-3); font-size: var(--text-sm); }
.p-event-roster { display: flex; flex-direction: column; gap: var(--space-3); margin: 0; padding: var(--space-4); border: 1px solid var(--line); border-radius: var(--radius-sm); min-inline-size: 0; }
.p-event-roster legend { padding-inline: var(--space-2); font-weight: 700; }
.p-event-issues { margin: var(--space-2) 0 0; padding-inline-start: var(--space-5); }
.p-event-list li { display: flex; flex-direction: column; gap: 2px; }
.p-event-list small { color: var(--ink-subtle); }
.p-event-bullets { padding-inline-start: var(--space-5); list-style: disc; gap: var(--space-1); color: var(--ink-muted); }
.p-event-bullets li { display: list-item; }
@media (max-width: 960px) { .p-event-grid { grid-template-columns: minmax(0, 1fr); } }
</style>
