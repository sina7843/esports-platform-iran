<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import {
  QAlert, QBadge, QButton, QCard, QCheckbox, QConfirmDialog, QContainer, QDataState, QDataTable, QFacts, QPageHeader, QSection, QTextField, formatJalali,
  type QDataTableColumn,
} from '@esp/ui';
import type { ApiClientError } from '../api/client';
import { esp02, type RulesPackage } from '../api/esp02';
import { toClientError } from '../errors';
import { stateLabel, t, type MessageKey } from '../i18n';
import { session } from '../session';
import { useDataState } from '../useDataState';
import { clean, cleanOrNull, compact, contractErrors, textError } from '../validators';
import { AmendmentSchema, ValidateSettingsBodySchema } from '@esp/contracts';

/** RULE-003/004/006/011: versioned package with cited clauses; acceptance records version, hash and time. */
const route = useRoute();
const p = ref<RulesPackage | null>(null);
const loading = ref(false);
const error = ref<ApiClientError | null>(null);
const actionError = ref<ApiClientError | null>(null);
const accepted = ref(false);
async function load() {
  loading.value = true;
  error.value = null;
  try {
    p.value = await esp02.rules(String(route.params['id']));
  } catch (e) {
    error.value = toClientError(e);
  } finally {
    loading.value = false;
  }
}
watch(() => route.params['id'], () => void load(), { immediate: true });
const busy = ref(false);
async function accept() {
  if (busy.value) return;
  busy.value = true;
  actionError.value = null;
  try {
    await esp02.acceptRules(String(route.params['id']));
    accepted.value = true;
  } catch (e) {
    actionError.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}
// RULE-004/005/007/010: manager actions; the server returns blockers and refuses illegal steps.
const notice = ref('');
async function manage(fn: () => Promise<unknown>, ok = '') {
  if (busy.value) return;
  busy.value = true;
  actionError.value = null;
  notice.value = '';
  try {
    await fn();
    notice.value = ok;
    await load();
  } catch (e) {
    actionError.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}
const id = () => String(route.params['id']);
const transition = (name: string) => manage(() => esp02.rulesTransition(id(), name, p.value!.version, null));
const rv = reactive({ translation: false, rights: false, ack: '', note: '' });
// client-side mirrors: RulesReviewSchema (ack keys ≤80 each, ≤500), ConflictCreateSchema (1–2000), AmendmentSchema, settings = JSON object
const tried = reactive({ review: false, conflict: false, amend: false, validate: false });
const ackKeys = () => rv.ack.split(/[,،]/).map((x) => clean(x)).filter(Boolean);
const rvErrs = computed(() => (tried.review ? compact({ ack: ackKeys().length > 500 ? t('fv.maxItems', { n: '۵۰۰' }) : ackKeys().some((k) => k.length > 80) ? t('fv.maxLen', { n: '۸۰' }) : undefined }) : {}));
async function review() {
  tried.review = true;
  if (busy.value || Object.keys(rvErrs.value).length) return;
  await manage(() =>
    esp02.rulesReview(id(), { translationReviewed: rv.translation, publisherRights: { reviewed: rv.rights, restrictions: null }, acknowledgedClauseKeys: ackKeys(), note: cleanOrNull(rv.note), expectedVersion: p.value!.version }),
  );
}
const cf = reactive({ description: '', resolution: '' });
const cfErrs = computed(() => (tried.conflict ? compact({ description: textError(cf.description, 1, 2000), resolution: textError(cf.resolution, 0, 2000) }) : {}));
async function conflict() {
  tried.conflict = true;
  if (busy.value || Object.keys(cfErrs.value).length) return;
  await manage(async () => { await esp02.rulesConflict(id(), cf.description.trim(), cleanOrNull(cf.resolution), p.value!.version); cf.description = ''; cf.resolution = ''; tried.conflict = false; });
}
/** RULE-005: an unresolved conflict blocks publishing until someone decides it */
const conflicts = computed(() => ((p.value as unknown as { conflicts?: { id: string; description: string; resolution: string | null }[] } | null)?.conflicts ?? []));
const answer = reactive<Record<string, string>>({});
const resolveConflict = (cid: string) => manage(() => esp02.rulesResolve(id(), cid, answer[cid]!.trim(), p.value!.version));
const am = reactive({ newVersion: '', reason: '', impact: '', reaccept: true, clauses: '' });
function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  // numbers typed with Persian digits are not JSON; retry with Latin digits (strings keep theirs when the first parse works)
  for (const v of [text, clean(text)]) {
    try {
      return { ok: true, value: JSON.parse(v) };
    } catch {
      /* next */
    }
  }
  return { ok: false };
}
const amParsed = () => parseJson(am.clauses.trim() || JSON.stringify(p.value?.clauses ?? []));
const amPayload = (clauses: unknown) => ({ newVersion: clean(am.newVersion), reason: am.reason.trim(), impactAssessment: am.impact.trim(), reacceptRequired: am.reaccept, clauses });
const amErrs = computed(() => {
  if (!tried.amend) return {} as Record<string, string>;
  const j = amParsed();
  const c = contractErrors(AmendmentSchema, amPayload(j.ok ? j.value : []));
  const first = (k: string) => c[k] ?? Object.entries(c).find(([x]) => x.startsWith(`${k}.`))?.[1];
  return compact({ newVersion: first('newVersion'), reason: first('reason'), impact: first('impactAssessment'), clauses: j.ok ? first('clauses') : t('fv.json') });
});
async function amend() {
  tried.amend = true;
  if (busy.value || Object.keys(amErrs.value).length) return;
  const j = amParsed();
  if (!j.ok) return;
  await manage(async () => {
    const next = await esp02.rulesAmend(id(), amPayload(j.value) as never);
    notice.value = next.id;
  });
}
const settingsText = ref('{}');
const settingsResult = ref<{ ok: boolean; violations: { key: string; reason: string; citation: string | null }[] } | null>(null);
const setErr = computed(() => {
  if (!tried.validate) return undefined;
  const j = parseJson(settingsText.value.trim() || '{}');
  // ValidateSettingsBodySchema: an object of string / number / boolean / array-of-scalar values
  return !j.ok ? t('fv.json') : j.value === null || typeof j.value !== 'object' || Array.isArray(j.value) || Object.keys(contractErrors(ValidateSettingsBodySchema, { settings: j.value })).length ? t('fv.format') : undefined;
});
async function validate() {
  tried.validate = true;
  const j = parseJson(settingsText.value.trim() || '{}');
  if (busy.value || !j.ok || setErr.value) return;
  actionError.value = null;
  busy.value = true;
  try {
    settingsResult.value = await esp02.validateSettings(id(), j.value as Record<string, unknown>);
  } catch (e) {
    actionError.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}

const ds = useDataState({ loading: computed(() => loading.value && !p.value), error });
const withdrawing = ref(false);
type Clause = RulesPackage['clauses'][number];
const clauseCols = computed<QDataTableColumn<Clause>[]>(() => [
  { key: 'key', header: t('rp.clauseId') }, { key: 'kind', header: t('rp.kind') }, { key: 'value', header: t('rp.value') },
  { key: 'allowed', header: t('rules.allowed') }, { key: 'citation', header: t('rules.citation') },
]);
const facts = computed(() => {
  const x = p.value;
  if (!x) return [];
  return [
    { label: t('rules.version'), value: x.versionLabel, ltr: true },
    { label: t('rules.reviewedAt'), value: x.reviewedAt ? formatJalali(x.reviewedAt, 'date') : '—' },
    { label: t('rules.nextReview'), value: x.nextReviewDueAt ? formatJalali(x.nextReviewDueAt, 'date') : '—' },
    { label: t('rules.applicability'), value: x.applicability },
    ...(x.adaptedFrom ? [{ label: t('rules.adaptedFrom'), value: `${x.adaptedFrom.packageId} — ${x.adaptedFrom.differences}` }] : []),
  ];
});
const rvTranslation = computed({ get: () => rv.translation, set: (v: boolean | null) => { rv.translation = !!v; } });
const rvRights = computed({ get: () => rv.rights, set: (v: boolean | null) => { rv.rights = !!v; } });
const amReaccept = computed({ get: () => am.reaccept, set: (v: boolean | null) => { am.reaccept = !!v; } });
function allowed(c: RulesPackage['clauses'][number]): string {
  if (!c.allowed) return '—';
  if (c.allowed.options) return c.allowed.options.join(' / ');
  return `${c.allowed.min ?? '…'} – ${c.allowed.max ?? '…'}`;
}
</script>

<template>
  <QContainer>
    <QDataState v-if="ds.state.value !== 'content' || !p" page v-bind="ds.props.value" @retry="load" />
    <div v-else class="k-stack p-rp">
      <QPageHeader
        :title="p.title" :breadcrumb="[{ label: t('shell.home'), href: '/' }, { label: t('rules.title'), href: '/rules' }, { label: p.title }]"
        :status="{ label: stateLabel(p.state), tone: p.state === 'published' ? 'success' : 'neutral' }" :description="t('rules.notOfficial')"
      >
        <template v-if="session.me && p.state === 'published'" #actions>
          <QBadge v-if="accepted" tone="success" icon="check">{{ t('rules.accepted') }}</QBadge>
          <QButton v-else variant="primary" icon="check" :loading="busy" @click="accept">{{ t('rules.accept') }}</QButton>
        </template>
      </QPageHeader>
      <QAlert v-if="p.label" tone="warning">{{ p.label }}</QAlert>
      <QAlert v-if="p.testOnly" tone="info">{{ t('rules.trialHelp') }}</QAlert>
      <QAlert v-if="p.supersededBy" tone="warning" :actions="[{ label: t('rp.newer'), href: `/rules/${p.supersededBy}` }]">{{ t('rules.superseded') }}</QAlert>
      <QAlert v-if="actionError" tone="danger">{{ actionError.message }}</QAlert>
      <QCard>
        <div class="k-stack">
          <QFacts :columns="3" :items="facts" />
          <p v-if="p.sourceUrl" class="p-rp-muted">{{ t('rules.source') }}: <a :href="p.sourceUrl" rel="noopener noreferrer" target="_blank" dir="ltr">{{ p.sourceUrl }}</a></p>
          <p v-if="!p.translationFa.reviewed" class="p-rp-muted">{{ t('rules.translationUnreviewed') }}</p>
        </div>
      </QCard>

      <QSection id="clauses" small :title="t('rules.clauses')">
        <QDataTable :caption="t('rules.clauses')" caption-hidden row-key="key" row-header="key" :columns="clauseCols" :rows="p.clauses">
          <template #cell-key="{ row }"><code class="q-mono q-ltr">{{ row.key }}</code></template>
          <template #cell-kind="{ row }"><QBadge :tone="row.kind === 'mandatory' ? 'info' : 'neutral'">{{ t(`rules.kind.${row.kind}` as MessageKey) }}</QBadge></template>
          <template #cell-value="{ row }"><bdi class="q-ltr">{{ row.value === null ? '—' : String(row.value) }}</bdi></template>
          <template #cell-allowed="{ row }"><bdi class="q-ltr">{{ allowed(row) }}</bdi></template>
          <template #cell-citation="{ row }"><span dir="auto">{{ row.citation }}</span></template>
        </QDataTable>
      </QSection>

      <QSection v-if="session.me && p.state === 'published'" id="validate" small :title="t('adm.validate')">
        <QCard>
          <div class="k-stack">
            <QTextField id="vs-json" v-model="settingsText" :label="t('adm.settingsJson')" multiline :rows="3" ltr :error="setErr" />
            <div><QButton variant="secondary" size="sm" :loading="busy" @click="validate">{{ t('adm.validate') }}</QButton></div>
            <QAlert v-if="settingsResult && settingsResult.ok" tone="success">{{ t('adm.valid') }}</QAlert>
            <ul v-else-if="settingsResult" class="p-rp-list" role="status">
              <li v-for="v in settingsResult.violations" :key="v.key"><code class="q-mono q-ltr">{{ v.key }}</code>: <bdi>{{ v.reason }}</bdi><span v-if="v.citation"> — {{ t('rules.citation') }}: <bdi>{{ v.citation }}</bdi></span></li>
            </ul>
          </div>
        </QCard>
      </QSection>

      <QSection v-if="p.blockers !== undefined" id="manage" small :title="t('adm.blockers')">
        <QCard>
          <div class="k-stack">
            <ul v-if="p.blockers.length" class="p-rp-list"><li v-for="b in p.blockers" :key="b"><bdi>{{ b }}</bdi></li></ul>
            <p v-else class="p-rp-muted">—</p>
            <QAlert v-if="notice" tone="success"><bdi class="q-ltr">{{ notice }}</bdi></QAlert>
            <div class="k-row">
              <QButton v-if="p.state === 'draft'" variant="secondary" size="sm" :disabled="busy" @click="transition('submit_for_review')">{{ t('rp.submit') }}</QButton>
              <QButton v-if="p.state === 'under_review'" variant="secondary" size="sm" :disabled="busy" @click="transition('return_to_draft')">{{ t('rp.toDraft') }}</QButton>
              <QButton v-if="p.state === 'under_review'" variant="primary" size="sm" :disabled="busy || p.blockers.length > 0" @click="transition('publish')">{{ t('rp.publish') }}</QButton>
              <QButton v-if="p.state === 'published'" variant="danger" size="sm" :disabled="busy" @click="withdrawing = true">{{ t('rp.withdraw') }}</QButton>
            </div>
            <form v-if="p.state !== 'published'" class="k-stack" novalidate @submit.prevent="review">
              <h3 class="h4 p-rp-h">{{ t('adm.review') }}</h3>
              <QCheckbox v-model="rvTranslation" :label="t('adm.translationReviewed')" />
              <QCheckbox v-model="rvRights" :label="t('adm.rightsReviewed')" />
              <QTextField id="rv-ack" v-model="rv.ack" :label="t('adm.ackKeys')" ltr :error="rvErrs.ack" />
              <div><QButton type="submit" variant="secondary" size="sm" :loading="busy">{{ t('adm.review') }}</QButton></div>
            </form>
            <ul v-if="conflicts.length" class="p-rp-list">
              <li v-for="c in conflicts" :key="c.id">
                <bdi>{{ c.description }}</bdi><span v-if="c.resolution"> — {{ t('adm.resolution') }}: <bdi>{{ c.resolution }}</bdi></span>
                <form v-else-if="['draft', 'under_review'].includes(p.state)" class="k-row" novalidate @submit.prevent="resolveConflict(c.id)">
                  <QTextField :id="`cr-${c.id}`" v-model="answer[c.id]" :label="t('adm.resolution')" :max-length="2000" />
                  <QButton type="submit" size="sm" variant="secondary" :disabled="!answer[c.id]?.trim()" :loading="busy">{{ t('cops.resolve') }}</QButton>
                </form>
              </li>
            </ul>
            <form class="k-stack" novalidate @submit.prevent="conflict">
              <h3 class="h4 p-rp-h">{{ t('adm.conflict') }}</h3>
              <QTextField id="cf-d" v-model="cf.description" :label="t('mgmt.description')" :error="cfErrs.description" />
              <QTextField id="cf-r" v-model="cf.resolution" :label="t('adm.resolution')" :error="cfErrs.resolution" />
              <div><QButton type="submit" variant="secondary" size="sm" :loading="busy">{{ t('adm.conflict') }}</QButton></div>
            </form>
            <form v-if="p.state === 'published'" class="k-stack" novalidate @submit.prevent="amend">
              <h3 class="h4 p-rp-h">{{ t('adm.amend') }}</h3>
              <QTextField id="am-v" v-model="am.newVersion" :label="t('adm.newVersion')" ltr :error="amErrs.newVersion" />
              <QTextField id="am-r" v-model="am.reason" :label="t('adm.reason')" :error="amErrs.reason" />
              <QTextField id="am-i" v-model="am.impact" :label="t('adm.impact')" multiline :rows="2" :error="amErrs.impact" />
              <QCheckbox v-model="amReaccept" :label="t('adm.reaccept')" />
              <QTextField id="am-c" v-model="am.clauses" :label="t('adm.clausesJson')" :hint="t('adm.clausesHint')" multiline :rows="5" ltr :error="amErrs.clauses" />
              <div><QButton type="submit" variant="secondary" size="sm" :loading="busy">{{ t('adm.amend') }}</QButton></div>
            </form>
          </div>
        </QCard>
      </QSection>
    </div>
    <QConfirmDialog :require-reason="false"
      :open="withdrawing" :title="t('rp.withdrawTitle')" :message="t('rp.withdrawBody')" :confirm-label="t('rp.withdraw')" :cancel-label="t('rp.cancel')"
      @close="withdrawing = false" @confirm="withdrawing = false; transition('withdraw')"
    />
  </QContainer>
</template>

<style scoped>
.p-rp { gap: var(--space-6); }
.p-rp-h { margin: 0; }
.p-rp-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-sm); }
.p-rp-list { margin: 0; padding-inline-start: var(--space-5); display: flex; flex-direction: column; gap: var(--space-2); font-size: var(--text-sm); }
</style>
