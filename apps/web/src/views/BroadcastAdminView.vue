<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { zonedWallTimeToUtc } from '@esp/contracts';
import { QAlert, QBadge, QButton, QCard, QCheckbox, QCode, QContainer, QDataState, QDateField, QPageHeader, QSection, QSegmentedControl, QSelect, QStatusBadge, QTextField, fa, formatJalali, num, useToast } from '@esp/ui';
import type { ApiClientError } from '../api/client';
import { esp06 as esp06Api } from '../api/esp06';
import { toClientError } from '../errors';
import { t } from '../i18n';
import { useLoad } from '../useLoad';
import { clean, cleanOrNull, compact, intError, isHttpsUrl, textError, toInt } from '../validators';
import MatchSelect from '../components/MatchSelect.vue';
import NameOf from '../components/NameOf.vue';
import PersonField from '../components/PersonField.vue';
/**
 * CAST-001..008 and COM-006 for one event: streams (primary/fallback, language, delay, status, next programme),
 * crew appointments, VOD/highlight/interview archive tied to matches, overlay tokens (shown once) and official
 * group messages with separate read/acknowledgement reporting.
 */
const esp06: typeof esp06Api = esp06Api;
const route = useRoute();
const eventId = computed(() => String(route.params['id']));
const { data, error, load } = useLoad(async () => ({
  streams: (await esp06.streams(eventId.value)).items,
  crew: (await esp06.crew(eventId.value)).items,
  overlays: (await esp06.overlays(eventId.value).catch(() => ({ items: [] }))).items,
  messages: (await esp06.officialList(eventId.value).catch(() => ({ items: [] }))).items,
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
// client-side mirror of the broadcast contracts (live.ts): errors show after the first submit of each form
const tried = reactive<Record<string, boolean>>({});
type Build = () => Record<string, string | undefined>;
const shown = (key: string, build: Build) => (tried[key] ? compact(build()) : {});
function guard(key: string, build: Build, fn: () => Promise<unknown>, ok?: string) {
  tried[key] = true;
  if (busy.value || Object.keys(compact(build())).length) return;
  tried[key] = false;
  return act(fn, ok);
}
const st = reactive({ label: '', language: 'fa', streamKey: '', role: 'primary' });
const stDelay = ref('30');
const ovHours = ref('12');
const delayText = reactive<Record<string, string>>({});
const delayModel = (id: string, d: number) => computed({ get: () => delayText[id] ?? String(d), set: (v: string) => { delayText[id] = v; } });
const vStream: Build = () => ({
  label: textError(st.label, 1, 80), language: textError(st.language, 2, 10), delay: intError(stDelay.value, 0, 3600),
  // the field holds a stream identifier, but a full address must be https
  streamKey: textError(st.streamKey, 1, 200) ?? (/^[a-z][a-z0-9+.-]*:\/\//i.test(st.streamKey.trim()) && !isHttpsUrl(st.streamKey) ? t('fv.https') : undefined),
});
const vNext = (id: string, d: number): Build => () => {
  const n = nextOf(id, d);
  return { title: textError(n.title, 1, 120), at: n.at && !Number.isNaN(Date.parse(n.at)) ? undefined : t('fv.date') };
};
const vDelay = (id: string, d: number): Build => () => ({ delay: intError(delayText[id] ?? String(d), 0, 3600) });
const vCrew: Build = () => ({ principalId: textError(crew.principalId, 1, 64), matchId: textError(crew.matchId, 0, 64) });
const vVideo: Build = () => ({
  title: textError(vid.title, 2, 200), matchId: textError(vid.matchId, 0, 64),
  url: !vid.url.trim() ? t('fv.required') : vid.url.trim().length > 500 ? t('fv.maxLen', { n: num(500) }) : isHttpsUrl(vid.url) ? undefined : t('fv.https'),
});
const vOverlay: Build = () => ({
  label: textError(ov.label, 1, 80), hours: intError(ovHours.value, 1, 168),
  widgets: ov.widgets.length ? undefined : t('fv.minItems', { n: num(1) }), streamId: ov.mode === 'synced' && !ov.streamId ? t('fv.choose') : undefined,
});
const vMsg: Build = () => ({ title: textError(msg.title, 3, 200), body: textError(msg.body, 5, 4000) });
const crew = reactive({ principalId: '', role: 'commentator', matchId: '' });
const vid = reactive({ kind: 'highlight', title: '', url: '', matchId: '', spoiler: true });
const ov = reactive({ streamId: '', mode: 'synced', widgets: ['scoreboard'] as string[], label: 'OBS', hours: 12 });
const createdOverlay = ref<{ token: string; url: string } | null>(null);
async function createOverlay() {
  tried['overlay'] = true;
  if (busy.value || Object.keys(compact(vOverlay())).length) return;
  tried['overlay'] = false;
  busy.value = true;
  failure.value = null;
  try {
    const r = await esp06.createOverlay(eventId.value, { streamId: ov.mode === 'synced' ? ov.streamId || null : null, mode: ov.mode, widgets: ov.widgets, matchId: null, label: ov.label.trim(), hours: toInt(ovHours.value, 1, 168) });
    createdOverlay.value = { token: r.token, url: `${location.origin}/overlay/${r.token}` };
    busy.value = false;
    await load();
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}
const next = reactive<Record<string, { title: string; at: string; delay: number }>>({});
const nextOf = (id: string, delay: number) => (next[id] ??= { title: '', at: '', delay });
const nextAt = (id: string, delay: number) => computed({ get: () => nextOf(id, delay).at || null, set: (v: string | null) => { nextOf(id, delay).at = v ?? ''; } });

const msg = reactive({ audience: 'participants', title: '', body: '', requiresAck: true });
const report = ref<Record<string, Record<string, number>>>({});
const { push } = useToast();
watch(notice, (n) => { if (n) push({ tone: 'success', message: n, duration: 3000 }); });
const spoiler = computed({ get: () => vid.spoiler, set: (v: boolean | null) => { vid.spoiler = !!v; } });
const reqAck = computed({ get: () => msg.requiresAck, set: (v: boolean | null) => { msg.requiresAck = !!v; } });
const WIDGETS = ['scoreboard', 'lineup', 'bracket', 'veto', 'sponsor', 'logo'];
const toggleWidget = (w: string, on: boolean | null) => { ov.widgets = on ? [...new Set([...ov.widgets, w])] : ov.widgets.filter((x) => x !== w); };
const opts = (keys: string[], prefix: string) => keys.map((k) => ({ value: k, label: t(`${prefix}.${k}` as never) }));
</script>

<template>
  <QContainer>
    <div class="k-stack p-bc">
      <QPageHeader compact :title="t('bc.title')" :description="t('bc.lead')" :breadcrumb="[{ label: t('shell.organizer'), href: '/organizer' }, { label: t('shell.events'), href: `/organizer/events/${eventId}` }, { label: t('bc.title') }]" />
      <QAlert v-if="failure" tone="danger">{{ failure.message }}</QAlert>
      <QDataState v-if="!data" :state="error ? (error.code === 'FORBIDDEN' ? 'forbidden' : 'error') : 'loading'" skeleton="cards" @retry="load" />
      <template v-else>
        <QSection id="streams" small :title="t('live.streams')" :description="t('bc.providerNote')">
          <div class="k-stack">
            <QCard v-for="s in data.streams" :key="s._id">
              <div class="k-stack">
                <div class="p-bc-head">
                  <strong><bdi>{{ s.label }}</bdi></strong>
                  <span class="p-bc-meta"><QStatusBadge :state="s.status" /> {{ s.language }} · {{ t(`live.role.${s.role}` as never) }} · {{ t('live.delay', { n: fa(s.delaySeconds) }) }}</span>
                </div>
                <QSegmentedControl
                  size="sm" :aria-label="t('bc.label')" :model-value="s.status" :options="opts(['live', 'offline', 'ended'], 'bc.status')"
                  @update:model-value="(x) => x && x !== s.status && act(() => esp06.updateStream(s._id, { status: x, expectedVersion: s.version }))"
                />
                <div class="p-bc-form k-fields">
                  <QTextField :id="`nx-t-${s._id}`" v-model="nextOf(s._id, s.delaySeconds).title" :label="t('bc.nextTitle')" :max-length="120" :error="shown(`next-${s._id}`, vNext(s._id, s.delaySeconds)).title" />
                  <QDateField :id="`nx-a-${s._id}`" v-model="nextAt(s._id, s.delaySeconds).value" :label="t('bc.nextAt')" with-time :error="shown(`next-${s._id}`, vNext(s._id, s.delaySeconds)).at" />
                  <QButton size="sm" variant="secondary" :loading="busy" @click="guard(`next-${s._id}`, vNext(s._id, s.delaySeconds), () => esp06.updateStream(s._id, { nextProgramme: { title: nextOf(s._id, s.delaySeconds).title.trim(), at: zonedWallTimeToUtc(nextOf(s._id, s.delaySeconds).at) }, expectedVersion: s.version }))">{{ t('bc.setNext') }}</QButton>
                </div>
                <div class="p-bc-form k-fields">
                  <QTextField :id="`dl-${s._id}`" v-model="delayModel(s._id, s.delaySeconds).value" :label="t('bc.delay')" input-mode="numeric" ltr :error="shown(`delay-${s._id}`, vDelay(s._id, s.delaySeconds)).delay" />
                  <QButton size="sm" variant="secondary" :loading="busy" @click="guard(`delay-${s._id}`, vDelay(s._id, s.delaySeconds), () => esp06.updateStream(s._id, { delaySeconds: toInt(delayText[s._id] ?? s.delaySeconds, 0, 3600)!, expectedVersion: s.version }))">{{ t('bc.saveDelay') }}</QButton>
                </div>
              </div>
            </QCard>
            <QCard>
              <form class="p-bc-grid k-fields" novalidate @submit.prevent="guard('stream', vStream, () => esp06.addStream(eventId, { label: st.label.trim(), streamKey: st.streamKey.trim(), language: clean(st.language), role: st.role, delaySeconds: toInt(stDelay, 0, 3600)! }))">
                <QTextField id="bs-l" v-model="st.label" :label="t('bc.label')" :max-length="80" :error="shown('stream', vStream).label" />
                <QTextField id="bs-k" v-model="st.streamKey" :label="t('bc.key')" ltr :max-length="200" :error="shown('stream', vStream).streamKey" />
                <QTextField id="bs-lg" v-model="st.language" :label="t('bc.language')" ltr :max-length="10" :error="shown('stream', vStream).language" />
                <QSelect id="bs-r" v-model="st.role" :label="t('res.roleLabel')" :options="[{ value: 'primary', label: t('live.role.primary') }, { value: 'fallback', label: t('live.role.fallback') }]" />
                <QTextField id="bs-d" v-model="stDelay" :label="t('bc.delay')" :hint="t('bc.delayHint')" input-mode="numeric" ltr :error="shown('stream', vStream).delay" />
                <div><QButton type="submit" variant="green" icon="plus" :loading="busy">{{ t('bc.addStream') }}</QButton></div>
              </form>
            </QCard>
          </div>
        </QSection>

        <QSection id="crew" small :title="t('bc.crew')">
          <QCard>
            <div class="k-stack">
              <ul v-if="data.crew.length" class="p-bc-rows">
                <li v-for="c in data.crew" :key="c._id"><span><NameOf :id="c.principalId" /> — {{ t(`bc.crewRole.${c.role}` as never) }}<span v-if="c.matchId"> (<NameOf :id="c.matchId" />)</span></span><QButton size="sm" variant="secondary" @click="act(() => esp06.endCrew(c._id))">{{ t('res.remove') }}</QButton></li>
              </ul>
              <form class="p-bc-grid k-fields" novalidate @submit.prevent="guard('crew', vCrew, () => esp06.addCrew(eventId, { principalId: clean(crew.principalId), role: crew.role, matchId: cleanOrNull(crew.matchId), streamId: null }))">
                <PersonField id="cr-p" v-model="crew.principalId" :label="t('res.principal')" :error="shown('crew', vCrew).principalId" />
                <QSelect id="cr-r" v-model="crew.role" :label="t('res.roleLabel')" :options="opts(['commentator', 'analyst', 'observer', 'producer'], 'bc.crewRole')" />
                <MatchSelect id="cr-m" :event-id="eventId" v-model="crew.matchId" :label="t('case.match')" :error="shown('crew', vCrew).matchId" />
                <div><QButton type="submit" size="sm" variant="secondary" :loading="busy">{{ t('res.appoint') }}</QButton></div>
              </form>
            </div>
          </QCard>
        </QSection>

        <QSection id="archive" small :title="t('bc.archive')">
          <QCard>
            <form class="p-bc-grid k-fields" novalidate @submit.prevent="guard('video', vVideo, () => esp06.addMedia(eventId, { kind: vid.kind, title: vid.title.trim(), url: vid.url.trim(), fileId: null, matchId: cleanOrNull(vid.matchId), streamId: null, offsetSeconds: null, occurredAt: null, spoiler: vid.spoiler }))">
              <QSelect id="vd-k" v-model="vid.kind" :label="t('nr.kind')" :options="opts(['vod', 'highlight', 'interview'], 'live.vid')" />
              <QTextField id="vd-t" v-model="vid.title" :label="t('nr.title')" :max-length="200" :error="shown('video', vVideo).title" />
              <QTextField id="vd-u" v-model="vid.url" :label="t('bc.url')" :hint="t('bc.urlHint')" type="url" ltr :max-length="500" :error="shown('video', vVideo).url" />
              <MatchSelect id="vd-m" :event-id="eventId" v-model="vid.matchId" :label="t('case.match')" :error="shown('video', vVideo).matchId" />
              <QCheckbox v-model="spoiler" :label="t('nr.spoiler')" />
              <div><QButton type="submit" variant="secondary" :loading="busy">{{ t('bc.addVideo') }}</QButton></div>
            </form>
          </QCard>
        </QSection>

        <QSection id="overlays" small :title="t('bc.overlays')" :description="t('bc.overlayNote')">
          <QCard>
            <div class="k-stack">
              <ul v-if="data.overlays.length" class="p-bc-rows">
                <li v-for="o in data.overlays" :key="o._id">
                  <span>{{ o.label }} — {{ o.mode === 'latest' ? t('ovl.latest') : t('ovl.syncedShort') }} · {{ o.widgets.join('، ') }} · {{ formatJalali(o.expiresAt) }}</span>
                  <QBadge v-if="o.revokedAt" tone="neutral">{{ t('bc.revoke') }}</QBadge>
                  <QButton v-else size="sm" variant="danger" @click="act(() => esp06.revokeOverlay(o._id))">{{ t('bc.revoke') }}</QButton>
                </li>
              </ul>
              <form class="k-stack" novalidate @submit.prevent="createOverlay">
                <div class="p-bc-grid k-fields">
                  <QSelect id="ov-m" v-model="ov.mode" :label="t('bc.mode')" :options="[{ value: 'synced', label: t('ovl.syncedShort') }, { value: 'latest', label: t('ovl.latest') }]" />
                  <QSelect v-if="ov.mode === 'synced'" id="ov-s" v-model="ov.streamId" :label="t('bc.stream')" :options="data.streams.map((s) => ({ value: s._id, label: s.label }))" :error="shown('overlay', vOverlay).streamId" />
                  <QTextField id="ov-l" v-model="ov.label" :label="t('bc.label')" :max-length="80" :error="shown('overlay', vOverlay).label" />
                  <QTextField id="ov-h2" v-model="ovHours" :label="t('bc.hours')" input-mode="numeric" ltr :error="shown('overlay', vOverlay).hours" />
                </div>
                <fieldset class="p-bc-set">
                  <legend>{{ t('bc.widgets') }}</legend>
                  <p v-if="shown('overlay', vOverlay).widgets" id="ov-w-error" role="alert" class="p-bc-meta">{{ shown('overlay', vOverlay).widgets }}</p>
                  <QCheckbox v-for="w in WIDGETS" :key="w" :model-value="ov.widgets.includes(w)" :label="t(`bc.w.${w}` as never)" @update:model-value="(v) => toggleWidget(w, v)" />
                </fieldset>
                <div><QButton type="submit" variant="green" icon="plus" :loading="busy">{{ t('bc.createOverlay') }}</QButton></div>
              </form>
              <QAlert v-if="createdOverlay" tone="warning" :title="t('bc.tokenOnce')"><QCode copy :label="t('bc.overlays')">{{ createdOverlay.url }}</QCode></QAlert>
            </div>
          </QCard>
        </QSection>

        <QSection id="official" small :title="t('bc.official')">
          <QCard>
            <div class="k-stack">
              <form class="k-stack" novalidate @submit.prevent="guard('msg', vMsg, () => esp06.sendOfficial(eventId, { audience: msg.audience, title: msg.title.trim(), body: msg.body.trim(), requiresAck: msg.requiresAck }), t('bc.sent'))">
                <div class="p-bc-grid k-fields">
                  <QSelect id="om-a" v-model="msg.audience" :label="t('bc.audience')" :options="opts(['participants', 'captains', 'staff'], 'bc.aud')" />
                  <QTextField id="om-t" v-model="msg.title" :label="t('nr.title')" :max-length="200" :error="shown('msg', vMsg).title" />
                </div>
                <QTextField id="om-b" v-model="msg.body" :label="t('nr.body')" multiline :rows="3" :max-length="4000" :error="shown('msg', vMsg).body" />
                <QCheckbox v-model="reqAck" :label="t('bc.requiresAck')" />
                <div><QButton type="submit" variant="primary" icon="send" :loading="busy">{{ t('bc.send') }}</QButton></div>
              </form>
              <ul v-if="data.messages.length" class="p-bc-rows">
                <li v-for="m in data.messages" :key="m._id">
                  <span>{{ m.title }} — {{ t(`bc.aud.${m.audience}` as never) }} · {{ num(m.recipients) }} · {{ formatJalali(m.createdAt) }}</span>
                  <span class="k-row">
                    <QButton size="sm" variant="ghost" @click="act(async () => { report[m._id] = (await esp06.officialReport(m._id)).totals; }, '')">{{ t('bc.report') }}</QButton>
                    <span v-if="report[m._id]" class="p-bc-meta">{{ t('bc.reportLine', { r: num(report[m._id]!['read'] ?? 0), a: num(report[m._id]!['acknowledged'] ?? 0), s: num(report[m._id]!['smsSent'] ?? 0), d: num(report[m._id]!['smsDelivered'] ?? 0) }) }}</span>
                  </span>
                </li>
              </ul>
            </div>
          </QCard>
        </QSection>
      </template>
    </div>
  </QContainer>
</template>

<style scoped>
.p-bc { gap: var(--space-7); }
.p-bc-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); }
.p-bc-meta { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); font-size: var(--text-caption); color: var(--ink-subtle); }
.p-bc-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr)); gap: var(--space-3); }
.p-bc-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr)); gap: var(--space-4); }
.p-bc-rows { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; }
.p-bc-rows li { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); padding-block: var(--space-3); border-block-end: 1px solid var(--line); font-size: var(--text-sm); }
.p-bc-set { margin: 0; padding: var(--space-4); border: 1px solid var(--line); border-radius: var(--radius-md); display: flex; flex-wrap: wrap; gap: var(--space-3) var(--space-5); }
.p-bc-set legend { padding-inline: var(--space-2); font-weight: 800; }
</style>
