<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { EventCreateSchema, zonedWallTimeToUtc } from '@esp/contracts';
import { QAlert, QButton, QCard, QContainer, QDataState, QDateField, QEventCard, QPageHeader, QSection, QSelect, QTextField, formatJalali } from '@esp/ui';
import type { ApiClientError } from '../api/client';
import { esp03 } from '../api/esp03';
import { toClientError } from '../errors';
import { formErrors, numOrNaN } from '../eventForms';
import { stateLabel, t } from '../i18n';
import { session } from '../session';

/** EVT-001/002: organizer's events per organization and the create-event form. */
const router = useRouter();
const orgIds = computed(() => [...new Set((session.me?.grants ?? []).filter((g) => g.scope.type === 'organization' && !g.revokedAt).map((g) => g.scope.id))]);
const orgId = ref(orgIds.value[0] ?? '');
const items = ref<Array<Record<string, unknown>>>([]);
const loading = ref(false);
const error = ref<ApiClientError | null>(null);
async function load() {
  if (!orgId.value) return;
  loading.value = true;
  error.value = null;
  try {
    items.value = (await esp03.orgEvents(orgId.value)).items;
  } catch (e) {
    error.value = toClientError(e);
  } finally {
    loading.value = false;
  }
}
watch(orgId, () => void load(), { immediate: true });

// numeric inputs stay strings so a typo is reported instead of silently becoming 0
const f = reactive({ name: '', slug: '', visibility: 'public', presence: 'online', startsAt: '' as string | null, endsAt: '' as string | null,
 description: '', contact: '', before: '100', after: '50', cancel: '100', dq: '0', refundText: '', cancellationTerms: '', disputeTerms: '', prizeTitle: '', prizeRial: '0', prizeResp: 'organizer' });
const failure = ref<ApiClientError | null>(null);
const tried = ref(false);
const txt = (v: string) => v.trim() || null;
function payload(): Record<string, unknown> {
  const prizeRial = numOrNaN(f.prizeRial);
  return {
    organizerOrgId: orgId.value, name: f.name.trim(), slug: f.slug.trim(), visibility: f.visibility, presence: f.presence,
    startsAt: f.startsAt ? zonedWallTimeToUtc(f.startsAt) : null, endsAt: f.endsAt ? zonedWallTimeToUtc(f.endsAt) : null,
    description: txt(f.description), contact: txt(f.contact),
    refundPolicy: f.refundText.trim() ? { beforeDeadlinePercent: numOrNaN(f.before), afterDeadlinePercent: numOrNaN(f.after), onEventCancelPercent: numOrNaN(f.cancel), onDisqualificationPercent: numOrNaN(f.dq), text: f.refundText.trim() } : null,
    cancellationTerms: txt(f.cancellationTerms), disputeTerms: txt(f.disputeTerms),
    prizes: f.prizeTitle.trim() ? [{ key: 'first', title: f.prizeTitle.trim(), kind: prizeRial > 0 ? 'cash' : 'non_cash', amountRial: prizeRial, responsible: f.prizeResp }] : [],
  };
}
/** EVT-001: same contract as the API (lengths, slug, ranges, end after start); nothing invalid is sent. */
const errs = computed(() => formErrors(EventCreateSchema, payload(), tried.value));
async function create() {
  failure.value = null;
  tried.value = true;
  if (Object.keys(errs.value).length) return;
  try {
    const { id } = await esp03.createEvent(payload());
    await router.push(`/organizer/events/${id}`);
  } catch (e) {
    failure.value = toClientError(e);
  }
}
const opts = (keys: string[], prefix: string) => keys.map((v) => ({ value: v, label: t(`${prefix}.${v}` as never) }));
</script>

<template>
  <QContainer>
    <div class="k-stack p-orgev">
      <QPageHeader compact :title="t('nav.organizer')" :description="t('evm.lead')">
        <template v-if="orgId" #actions><QButton variant="primary" icon="plus" href="#create">{{ t('evm.create') }}</QButton></template>
      </QPageHeader>
      <QCard>
        <QSelect v-if="orgIds.length" id="ev-org" v-model="orgId" :label="t('evm.org')" :options="orgIds.map((o) => ({ value: o, label: o }))" />
        <!-- OPEN-QUESTION(organizer): organization names need backlog 0.2; the organization ID is shown -->
        <QTextField v-else id="ev-org" v-model="orgId" :label="t('evm.org')" ltr />
      </QCard>
      <QDataState
        v-if="loading || error || (!!orgId && !items.length)" :state="error ? (error.code === 'FORBIDDEN' ? 'forbidden' : 'error') : loading ? 'loading' : 'empty'"
        skeleton="cards" icon="trophy" :empty-title="t('oe.empty')" @retry="load"
      />
      <div v-else class="k-grid">
        <QEventCard
          v-for="e in items" :key="String(e.id)" :href="`/organizer/events/${e.id}`" :title="String(e.name)" :status="(e.state === 'active' ? 'live' : String(e.state)) as never"
          :status-label="stateLabel(String(e.state))" :date="e.startsAt ? formatJalali(String(e.startsAt), 'date') : undefined"
        />
      </div>

      <QSection v-if="orgId" id="create" small :title="t('evm.create')">
        <QCard>
          <form class="k-stack" novalidate @submit.prevent="create">
            <div class="p-orgev-grid">
              <QTextField id="ev-name" v-model="f.name" :label="t('events.name')" :error="errs.name" :max-length="160" required />
              <QTextField id="ev-slug" v-model="f.slug" :label="t('adm.slug')" :hint="t('evm.slugHint')" :error="errs.slug ? t('fv.slug') : undefined" :max-length="60" required ltr />
              <QSelect id="ev-vis" v-model="f.visibility" :label="t('evm.visibility')" :options="opts(['public', 'private', 'invite', 'link_only'], 'evm.vis')" />
              <QSelect id="ev-pres" v-model="f.presence" :label="t('reg.presence')" :options="opts(['online', 'offline', 'hybrid'], 'reg.presence')" />
              <QDateField id="ev-start" v-model="f.startsAt" :label="t('evm.startsTehran')" :error="errs.startsAt" with-time />
              <QDateField id="ev-end" v-model="f.endsAt" :label="t('evm.endsTehran')" :error="errs.endsAt" with-time />
              <QTextField id="ev-contact" v-model="f.contact" :label="t('reg.contact')" :error="errs.contact" :max-length="300" />
            </div>
            <QTextField id="ev-desc" v-model="f.description" :label="t('mgmt.description')" :error="errs.description" :max-length="10000" multiline :rows="3" />
            <fieldset class="p-orgev-set">
              <legend>{{ t('reg.refundPolicy') }}</legend>
              <div class="p-orgev-grid">
                <QTextField id="ev-rb" v-model="f.before" :error="errs['refundPolicy.beforeDeadlinePercent']" :label="t('evm.pBefore')" input-mode="numeric" ltr />
                <QTextField id="ev-ra" v-model="f.after" :error="errs['refundPolicy.afterDeadlinePercent']" :label="t('evm.pAfter')" input-mode="numeric" ltr />
                <QTextField id="ev-rc" v-model="f.cancel" :error="errs['refundPolicy.onEventCancelPercent']" :label="t('evm.pCancel')" input-mode="numeric" ltr />
                <QTextField id="ev-rd" v-model="f.dq" :error="errs['refundPolicy.onDisqualificationPercent']" :label="t('evm.pDq')" input-mode="numeric" ltr />
              </div>
              <QTextField id="ev-rt" v-model="f.refundText" :error="errs['refundPolicy.text']" :max-length="4000" :label="t('evm.refundText')" :hint="t('evm.refundTextHint')" multiline :rows="2" />
            </fieldset>
            <QTextField id="ev-ct" v-model="f.cancellationTerms" :error="errs.cancellationTerms" :max-length="4000" :label="t('reg.cancelTerms')" multiline :rows="2" />
            <QTextField id="ev-dt" v-model="f.disputeTerms" :error="errs.disputeTerms" :max-length="4000" :label="t('reg.disputeTerms')" multiline :rows="2" />
            <fieldset class="p-orgev-set">
              <legend>{{ t('reg.prizes') }}</legend>
              <div class="p-orgev-grid">
                <QTextField id="ev-pt" v-model="f.prizeTitle" :error="errs['prizes.0.title']" :max-length="120" :label="t('adm.title')" />
                <QTextField id="ev-pr" v-model="f.prizeRial" :error="errs['prizes.0.amountRial'] ? t('fv.rial') : undefined" :label="t('evm.amountRial')" input-mode="numeric" ltr />
                <QSelect id="ev-pp" v-model="f.prizeResp" :label="t('reg.responsible')" :options="opts(['platform', 'organizer', 'sponsor'], 'reg.resp')" />
              </div>
            </fieldset>
            <QAlert v-if="tried && Object.keys(errs).length" tone="warning" role="alert">{{ t('fv.fix') }}</QAlert>
            <QAlert v-if="failure" tone="danger">{{ failure.message }}</QAlert>
            <div><QButton type="submit" variant="primary" icon="plus" :disabled="!f.name || !f.slug">{{ t('evm.createDraft') }}</QButton></div>
          </form>
        </QCard>
      </QSection>
    </div>
  </QContainer>
</template>

<style scoped>
.p-orgev { gap: var(--space-6); }
.p-orgev-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: var(--space-4); }
.p-orgev-set { margin: 0; padding: var(--space-4); border: 1px solid var(--line); border-radius: var(--radius-md); display: flex; flex-direction: column; gap: var(--space-4); }
.p-orgev-set legend { padding-inline: var(--space-2); font-weight: 800; }
</style>
