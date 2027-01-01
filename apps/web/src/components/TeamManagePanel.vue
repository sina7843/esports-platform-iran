<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { CalendarKinds, RecruitmentKinds, TeamRoles } from '@esp/contracts';
import { QBadge, QButton, QCard, QDateField, QEmptyState, QIcon, QSelect, QStatusBadge, QTabs, QTextField, fa, formatJalali, useToast } from '@esp/ui';
import type { ApiClientError } from '../api/client';
import { esp02, type Application, type CalendarEntry, type JoinRequest, type RecruitmentAd, type Scrim, type TeamPage } from '../api/esp02';
import { toClientError } from '../errors';
import { stateLabel, t, type MessageKey } from '../i18n';
import { clean, cleanOrNull, compact, intError, textError, toInstant, toInt } from '../validators';
import NameOf from './NameOf.vue';
import PersonField from './PersonField.vue';

/**
 * TEAM-004/005/007, REC-001/003/004/005 management for team staff. Every action is authorized by the server
 * against the caller's grant in this team's scope; this panel only offers the controls.
 */
const props = defineProps<{ team: TeamPage; myRole: string; me: string }>();
const emit = defineEmits<{ changed: [] }>();
/** Template-facing alias (plain object, not a ref). */
const call: typeof esp02 = esp02;
const { push } = useToast();
const failure = ref<ApiClientError | null>(null);
const notice = ref('');
watch(notice, (n) => { if (n) push({ tone: 'success', message: n, duration: 3000 }); });
watch(failure, (f) => { if (f) push({ tone: 'danger', message: f.message }); });
const assignable = TeamRoles.filter((r) => r !== 'owner');
const busy = ref(false);
/** QDateField gives Tehran wall time with its offset; toInstant turns it into the UTC instant the API takes. */
const dtErr = (v: string | null) => (!v ? t('fv.required') : toInstant(v) == null ? t('fv.date') : undefined);
const orderErr = (a: string | null, b: string | null) => (a && b && toInstant(a) && toInstant(b) && Date.parse(toInstant(b)!) <= Date.parse(toInstant(a)!) ? t('fv.dateOrder') : undefined);

async function act(fn: () => Promise<unknown>, ok = t('mg.saved'), reloadTeam = false) {
  if (busy.value) return;
  busy.value = true;
  failure.value = null;
  notice.value = '';
  try {
    await fn();
    notice.value = ok;
    await loadAll();
    if (reloadTeam) emit('changed');
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}

const calendar = ref<CalendarEntry[]>([]);
const joins = ref<JoinRequest[]>([]);
const ads = ref<RecruitmentAd[]>([]);
const apps = reactive<Record<string, Application[]>>({});
const scrims = ref<Scrim[]>([]);
async function loadAll() {
  const id = props.team.id;
  const settle = async <T,>(p: Promise<T>, set: (v: T) => void) => p.then(set).catch(() => undefined); // a forbidden list stays empty
  await Promise.all([
    settle(esp02.calendar(id), (r) => (calendar.value = r.items)),
    settle(esp02.joinRequests(id), (r) => (joins.value = r.items.filter((j) => j.state === 'pending'))),
    settle(esp02.teamAds(id), (r) => (ads.value = r.items)),
    settle(esp02.teamScrims(id), (r) => (scrims.value = r.items)),
  ]);
}
onMounted(loadAll);
async function loadApps(adId: string) {
  try {
    apps[adId] = (await esp02.adApplications(adId)).items;
  } catch (e) {
    failure.value = toClientError(e);
  }
}

const roleFor = reactive<Record<string, string>>({});
const transfer = reactive({ to: '', note: '' });
const cal = reactive({ kind: 'practice', title: '', startsAt: null as string | null, endsAt: null as string | null, note: '' });
const ad = reactive({ kind: 'player', role: '', level: '', city: '', activityHours: '', description: '' });
const scrim = reactive({ level: '', windowStart: null as string | null, windowEnd: null as string | null, server: '', conditions: '' });
const result = reactive<Record<string, { mine: string; theirs: string }>>({});
const res = (id: string) => (result[id] ??= { mine: '0', theirs: '0' });
const opponentOf = (s: Scrim) => (s.requester.id === props.team.id ? (s.proposal?.teamId ?? '') : s.requester.id);

// client-side mirrors of the API contracts (CalendarEventSchema, RecruitmentAdSchema, ScrimRequestSchema, OwnershipTransferRequestSchema, ScrimResultSchema)
const tried = reactive({ cal: false, ad: false, scrim: false, tr: false });
const resTried = reactive<Record<string, boolean>>({});
const calErrs = computed(() => (tried.cal ? compact({ title: textError(cal.title, 1, 120), startsAt: dtErr(cal.startsAt), endsAt: dtErr(cal.endsAt) ?? orderErr(cal.startsAt, cal.endsAt), note: textError(cal.note, 0, 1000) }) : {}));
const adErrs = computed(() => (tried.ad ? compact({ description: textError(ad.description, 1, 3000), role: textError(ad.role, 0, 40), level: textError(ad.level, 0, 40), city: textError(ad.city, 0, 60), activityHours: textError(ad.activityHours, 0, 120) }) : {}));
const scrimErrs = computed(() => (tried.scrim ? compact({ windowStart: dtErr(scrim.windowStart), windowEnd: dtErr(scrim.windowEnd) ?? orderErr(scrim.windowStart, scrim.windowEnd), level: textError(scrim.level, 0, 40), server: textError(scrim.server, 0, 60), conditions: textError(scrim.conditions, 0, 1000) }) : {}));
const trErrs = computed(() => (tried.tr ? compact({ to: textError(transfer.to, 1, 64), note: textError(transfer.note, 0, 1000) }) : {}));
const resErrs = (id: string) => (resTried[id] ? compact({ mine: intError(res(id).mine, 0), theirs: intError(res(id).theirs, 0) }) : {});
const none = (e: Record<string, string>) => Object.keys(e).length === 0;
function submitCal() {
  tried.cal = true;
  if (busy.value || !none(calErrs.value)) return;
  return act(() => call.addCalendar(props.team.id, { kind: cal.kind, title: cal.title.trim(), startsAt: toInstant(cal.startsAt)!, endsAt: toInstant(cal.endsAt)!, note: cleanOrNull(cal.note) }));
}
function submitAd() {
  tried.ad = true;
  if (busy.value || !none(adErrs.value)) return;
  return act(() => call.createAd(props.team.id, { kind: ad.kind, gameId: props.team.gameId, role: cleanOrNull(ad.role), level: cleanOrNull(ad.level), city: cleanOrNull(ad.city), activityHours: cleanOrNull(ad.activityHours), description: ad.description.trim() }));
}
function submitScrim() {
  tried.scrim = true;
  if (busy.value || !none(scrimErrs.value)) return;
  return act(() => call.createScrim(props.team.id, { gameId: props.team.gameId, level: cleanOrNull(scrim.level), windowStart: toInstant(scrim.windowStart)!, windowEnd: toInstant(scrim.windowEnd)!, server: cleanOrNull(scrim.server), conditions: cleanOrNull(scrim.conditions) }));
}
function submitResult(s: Scrim) {
  resTried[s.id] = true;
  if (busy.value || !none(resErrs(s.id))) return;
  return act(() => call.scrimResult(s.id, props.team.id, [{ teamId: props.team.id, score: toInt(res(s.id).mine)! }, { teamId: opponentOf(s), score: toInt(res(s.id).theirs)! }], s.version));
}
function submitTransfer() {
  tried.tr = true;
  if (busy.value || !none(trErrs.value)) return;
  return act(() => call.requestTransfer(props.team.id, clean(transfer.to), cleanOrNull(transfer.note)), t('mgmt.transferSent'));
}

const tab = ref('members');
const tabs = computed(() => [
  { key: 'members', label: t('mgmt.roleChange'), icon: 'users' as const, count: props.team.currentMembers.length },
  { key: 'joins', label: t('mgmt.joinRequests'), icon: 'inbox' as const, count: joins.value.length },
  { key: 'calendar', label: t('mgmt.calendar'), icon: 'calendar' as const, count: calendar.value.length },
  { key: 'ads', label: t('mgmt.ads'), icon: 'flag' as const, count: ads.value.filter((a) => a.state === 'open').length },
  { key: 'scrims', label: t('mgmt.scrims'), icon: 'swords' as const, count: scrims.value.filter((s) => s.state === 'proposed').length },
  ...(props.myRole === 'owner' ? [{ key: 'owner', label: t('mgmt.transfer'), icon: 'crown' as const }] : []),
]);
const roleOpts = assignable.map((r) => ({ value: r, label: t(`role.${r}` as MessageKey) }));
const APP_ACTIONS = ['invite_tryout', 'start_review', 'accept', 'reject'] as const;
</script>

<template>
  <QCard id="team-manage" as="section" class="p-mg" aria-labelledby="mg-h">
    <div class="k-stack">
      <div class="p-mg-head">
        <h2 id="mg-h" class="h4 p-mg-title"><QIcon name="settings" :size="20" /> {{ t('mg.title') }}</h2>
        <QBadge tone="green" icon="shield">{{ t('mg.yourRole', { role: t(`role.${myRole}` as MessageKey) }) }}</QBadge>
      </div>
      <p class="p-mg-muted">{{ t('mg.note') }}</p>

      <QTabs v-model="tab" variant="line" overflow="wrap" :items="tabs" :aria-label="t('mg.title')">
        <template #panel="{ item }">
          <ul v-if="item.key === 'members'" class="p-mg-rows">
            <li v-for="m in team.currentMembers" :key="m.principalId">
              <span><bdi><strong>{{ m.nickname }}</strong></bdi> <span class="p-mg-muted">{{ t(`role.${m.role}` as MessageKey) }}</span></span>
              <span v-if="m.principalId === me" class="p-mg-muted">{{ t('mg.you') }}</span>
              <span v-else-if="m.role === 'owner'" class="p-mg-muted">{{ t('role.owner') }}</span>
              <span v-else class="p-mg-bar">
                <QSelect :id="`rc-${m.principalId}`" :model-value="roleFor[m.principalId] ?? m.role" :label="t('teams.role')" hide-label :options="roleOpts" @update:model-value="(v?: string) => (roleFor[m.principalId] = v ?? m.role)" />
                <QButton size="sm" variant="secondary" :disabled="!roleFor[m.principalId] || roleFor[m.principalId] === m.role" @click="act(() => call.changeRole(team.id, m.principalId, roleFor[m.principalId]!), t('mg.saved'), true)">{{ t('mgmt.save') }}</QButton>
              </span>
            </li>
          </ul>

          <div v-else-if="item.key === 'joins'">
            <QEmptyState v-if="!joins.length" compact icon="inbox" :title="t('mg.noJoins')" />
            <ul v-else class="p-mg-rows">
              <li v-for="j in joins" :key="j.id">
                <span><NameOf :id="j.principalId" /> — {{ t(`role.${j.role}` as MessageKey) }}<span v-if="j.message" class="p-mg-muted"> · <bdi>{{ j.message }}</bdi></span></span>
                <span class="k-row">
                  <QButton size="sm" variant="green" @click="act(() => call.joinRequestAction(j.id, 'accept'), t('mg.saved'), true)">{{ t('teams.accept') }}</QButton>
                  <QButton size="sm" variant="secondary" @click="act(() => call.joinRequestAction(j.id, 'decline'))">{{ t('teams.decline') }}</QButton>
                </span>
              </li>
            </ul>
          </div>

          <div v-else-if="item.key === 'calendar'" class="k-stack">
            <ul v-if="calendar.length" class="p-mg-rows">
              <li v-for="c in calendar" :key="c.id">
                <span><bdi>{{ c.title }}</bdi> · <span class="p-mg-muted">{{ formatJalali(c.startsAt) }}</span></span>
                <QButton size="sm" variant="ghost" icon="trash" @click="act(() => call.deleteCalendar(team.id, c.id))">{{ t('mgmt.delete') }}</QButton>
              </li>
            </ul>
            <form class="p-mg-grid k-fields" novalidate @submit.prevent="submitCal">
              <QSelect id="c-kind" v-model="cal.kind" :label="t('mgmt.kind')" :options="CalendarKinds.map((k) => ({ value: k, label: k }))" />
              <QTextField id="c-title" v-model="cal.title" :label="t('mgmt.title')" :error="calErrs.title" />
              <QDateField id="c-start" v-model="cal.startsAt" :label="t('mgmt.startsAt')" with-time disable-past :error="calErrs.startsAt" />
              <QDateField id="c-end" v-model="cal.endsAt" :label="t('mgmt.endsAt')" with-time disable-past :error="calErrs.endsAt" />
              <div><QButton type="submit" variant="green" icon="plus" :loading="busy">{{ t('mgmt.addEvent') }}</QButton></div>
            </form>
          </div>

          <div v-else-if="item.key === 'ads'" class="k-stack">
            <div v-for="a in ads" :key="a.id" class="k-stack p-mg-item">
              <div class="p-mg-head"><span><strong>{{ t(`role.${a.kind}` as never) }}</strong> · <bdi>{{ a.description }}</bdi></span><QStatusBadge :state="a.state" /></div>
              <div class="k-row">
                <QButton size="sm" variant="secondary" icon="inbox" @click="loadApps(a.id)">{{ t('mgmt.applications') }}</QButton>
                <QButton v-if="a.state === 'open'" size="sm" variant="danger" @click="act(() => call.closeAd(a.id))">{{ t('mgmt.close') }}</QButton>
              </div>
              <ul v-if="apps[a.id]" class="p-mg-rows">
                <li v-for="ap in apps[a.id]" :key="ap.id">
                  <span><bdi>{{ ap.nickname ?? ap.principalId }}</bdi> <QStatusBadge :state="ap.state" /></span>
                  <span class="k-row">
                    <QButton v-for="action in APP_ACTIONS" :key="action" size="sm" :variant="action === 'accept' ? 'green' : action === 'reject' ? 'danger' : 'secondary'" @click="act(async () => { await call.decideApplication(ap.id, action, ap.version); await loadApps(a.id); })">{{ t(`mg.app.${action}` as MessageKey) }}</QButton>
                  </span>
                </li>
                <li v-if="!apps[a.id]!.length" class="p-mg-muted">—</li>
              </ul>
            </div>
            <form class="k-stack p-mg-item" novalidate @submit.prevent="submitAd">
              <h3 class="p-mg-h3">{{ t('mgmt.newAd') }}</h3>
              <div class="p-mg-grid k-fields">
                <QSelect id="ad-kind" v-model="ad.kind" :label="t('mgmt.kind')" :options="RecruitmentKinds.map((k) => ({ value: k, label: k }))" />
                <QTextField id="ad-role" v-model="ad.role" :label="t('teams.role')" :error="adErrs.role" />
                <QTextField id="ad-level" v-model="ad.level" :label="t('rec.filterLevel')" :error="adErrs.level" />
                <QTextField id="ad-city" v-model="ad.city" :label="t('rec.filterCity')" :error="adErrs.city" />
              </div>
              <QTextField id="ad-desc" v-model="ad.description" :label="t('mgmt.description')" multiline :rows="2" :error="adErrs.description" />
              <div><QButton type="submit" variant="green" icon="plus" :loading="busy">{{ t('mgmt.newAd') }}</QButton></div>
            </form>
          </div>

          <div v-else-if="item.key === 'scrims'" class="k-stack">
            <p class="p-mg-muted">{{ t('rec.friendly') }}</p>
            <div v-for="s in scrims" :key="s.id" class="k-stack p-mg-item">
              <div class="p-mg-head"><span>{{ formatJalali(s.windowStart) }}</span><QBadge tone="neutral">{{ stateLabel(s.state) }}</QBadge></div>
              <div class="k-row">
                <template v-if="s.state === 'proposed' && s.requester.id === team.id">
                  <QButton size="sm" variant="green" @click="act(() => call.scrimAction(s.id, 'accept'))">{{ t('teams.accept') }}</QButton>
                  <QButton size="sm" variant="secondary" @click="act(() => call.scrimAction(s.id, 'decline'))">{{ t('teams.decline') }}</QButton>
                </template>
                <QButton v-if="['open', 'proposed', 'accepted'].includes(s.state) && s.requester.id === team.id" size="sm" variant="ghost" @click="act(() => call.scrimAction(s.id, 'cancel'))">{{ t('mgmt.close') }}</QButton>
              </div>
              <form v-if="s.state === 'accepted'" class="p-mg-grid k-fields" novalidate @submit.prevent="submitResult(s)">
                <QTextField :id="`sm-${s.id}`" v-model="res(s.id).mine" :label="t('mgmt.myScore')" input-mode="numeric" ltr :error="resErrs(s.id).mine" />
                <QTextField :id="`st-${s.id}`" v-model="res(s.id).theirs" :label="t('mgmt.theirScore')" input-mode="numeric" ltr :error="resErrs(s.id).theirs" />
                <div><QButton type="submit" size="sm" variant="secondary" :loading="busy">{{ t('mgmt.result') }}</QButton></div>
              </form>
            </div>
            <form class="p-mg-grid k-fields p-mg-item" novalidate @submit.prevent="submitScrim">
              <QDateField id="s-start" v-model="scrim.windowStart" :label="t('mgmt.startsAt')" with-time disable-past :error="scrimErrs.windowStart" />
              <QDateField id="s-end" v-model="scrim.windowEnd" :label="t('mgmt.endsAt')" with-time disable-past :error="scrimErrs.windowEnd" />
              <QTextField id="s-level" v-model="scrim.level" :label="t('rec.filterLevel')" :error="scrimErrs.level" />
              <QTextField id="s-server" v-model="scrim.server" :label="t('rec.server')" ltr :error="scrimErrs.server" />
              <div><QButton type="submit" variant="green" icon="plus" :loading="busy">{{ t('mgmt.newScrim') }}</QButton></div>
            </form>
          </div>

          <form v-else class="k-stack" novalidate @submit.prevent="submitTransfer">
            <div class="p-mg-grid k-fields">
              <PersonField id="tr-to" v-model="transfer.to" :label="t('mgmt.transferTo')" :error="trErrs.to" />
              <QTextField id="tr-note" v-model="transfer.note" :label="t('mgmt.transferNote')" :error="trErrs.note" />
            </div>
            <div><QButton type="submit" variant="danger" icon="crown" :loading="busy">{{ t('mgmt.transfer') }}</QButton></div>
            <p class="p-mg-muted">{{ t('mg.transferHint', { n: fa(team.currentMembers.length) }) }}</p>
          </form>
        </template>
      </QTabs>
    </div>
  </QCard>
</template>

<style scoped>
.p-mg { border: 1px solid var(--green-line); }
.p-mg-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); }
.p-mg-title { margin: 0; display: inline-flex; align-items: center; gap: var(--space-2); color: var(--green-text); }
.p-mg-h3 { margin: 0; font-size: var(--text-md); font-weight: 800; }
.p-mg-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-caption); }
.p-mg-rows { margin: 0; padding: 0; list-style: none; }
.p-mg-rows > li { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); padding-block: var(--space-3); border-block-end: 1px solid var(--line); }
.p-mg-bar { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; }
.p-mg-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr)); gap: var(--space-3); }
.p-mg-item { padding-block-start: var(--space-4); border-block-start: 1px solid var(--line); }
</style>
