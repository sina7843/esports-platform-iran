<script setup lang="ts">
import { computed, ref } from 'vue';
import { QAlert, QBadge, QButton, QCard, QContainer, QDataState, QEmptyState, QFilterBar, QOrganizerCard, QPageHeader, QSection, QTextField, fa, useToast } from '@esp/ui';
import { OrganizationCreateSchema } from '@esp/contracts';
import { esp02, type OrganizerApplication } from '../api/esp02';
import { api } from '../api/client';
import { toClientError } from '../errors';
import { stateLabel, t } from '../i18n';
import { session, setMe } from '../session';
import { useDataState } from '../useDataState';
import { useLoad } from '../useLoad';
import { clean, cleanOrNull, contractErrors, textError } from '../validators';
import NameOf from '../components/NameOf.vue';
import ScopeSelect from '../components/ScopeSelect.vue';

/**
 * Spec docs/redesign/03-specs/organizers.md — ADM-002/003/004: verified organizers and the application any user can
 * submit for their organization. City/event counts need backlog 3.1 / 11.6, so those card fields are omitted.
 */
const { push } = useToast();
const list = useLoad(() => esp02.organizers({}));
const mine = useLoad(() => (session.me ? esp02.myOrganizerApplications() : Promise.resolve({ items: [] })));
const ds = useDataState({ loading: computed(() => list.loading.value && !list.data.value), error: list.error, empty: () => !!list.data.value && !list.data.value.items.length });
const query = ref('');
const shown = computed(() => (list.data.value?.items ?? []).filter((o) => o.name.toLowerCase().includes(query.value.trim().toLowerCase())));

const form = ref({ organizationId: '', description: '', experience: '' });
const touched = ref(false);
const busy = ref(false);
const failure = ref('');
// OrganizerApplicationSchema: organizationId 1–64, description 20–4000, experience ≤ 4000
const orgErr = computed(() => (touched.value ? (!form.value.organizationId.trim() ? t('og.orgErr') : textError(form.value.organizationId, 1, 64)) : undefined));
const descErr = computed(() => (touched.value ? (form.value.description.trim().length < 20 ? t('og.descErr') : textError(form.value.description, 20, 4000)) : undefined));
const expErr = computed(() => (touched.value ? textError(form.value.experience, 0, 4000) : undefined));
// the creator becomes the owner of the new organization, so it can apply at once
const orgCount = ref<number | null>(null);
const pickerKey = ref(0);
const creating = ref(false);
const org = ref({ name: '', slug: '', city: '', description: '' });
const orgTried = ref(false);
const orgBody = computed(() => ({ name: org.value.name.trim(), slug: clean(org.value.slug), city: cleanOrNull(org.value.city), description: cleanOrNull(org.value.description) }));
const orgErrs = computed(() => (orgTried.value ? contractErrors(OrganizationCreateSchema, orgBody.value) : {}));
async function createOrg() {
  orgTried.value = true;
  if (busy.value || Object.keys(orgErrs.value).length) return;
  busy.value = true;
  failure.value = '';
  try {
    const { id } = await esp02.createOrganization(orgBody.value);
    creating.value = orgTried.value = false;
    org.value = { name: '', slug: '', city: '', description: '' };
    form.value.organizationId = id;
    pickerKey.value++;
    push({ tone: 'success', message: t('og.orgCreated'), duration: 4000 });
    setMe(await api.me()); // the new role changes what the menus show
  } catch (e) {
    failure.value = toClientError(e).message;
  } finally {
    busy.value = false;
  }
}
const answering = ref<OrganizerApplication | null>(null);
const answer = ref('');
const answerTried = ref(false);
const answerErr = computed(() => (answerTried.value ? textError(answer.value, 1, 2000) : undefined));
const reviewNote = (a: OrganizerApplication) => [...a.history].reverse().find((h) => h.state === a.state)?.note ?? '';
async function sendAnswer() {
  answerTried.value = true;
  const a = answering.value;
  if (!a || busy.value || answerErr.value) return;
  busy.value = true;
  failure.value = '';
  try {
    await esp02.resubmitOrganizer(a.id, { note: answer.value.trim(), expectedVersion: a.version });
    answering.value = null;
    answer.value = '';
    answerTried.value = false;
    push({ tone: 'success', message: t('og.sent'), duration: 4000 });
    await mine.load();
  } catch (e) {
    failure.value = toClientError(e).message;
  } finally {
    busy.value = false;
  }
}
async function submit() {
  touched.value = true;
  if (busy.value || orgErr.value || descErr.value || expErr.value) return;
  busy.value = true;
  failure.value = '';
  try {
    await esp02.applyOrganizer({ organizationId: form.value.organizationId.trim(), description: form.value.description.trim(), experience: form.value.experience.trim() || null, contactPhone: null });
    form.value = { organizationId: '', description: '', experience: '' };
    touched.value = false;
    push({ tone: 'success', message: t('og.sent'), duration: 4000 });
    await mine.load();
  } catch (e) {
    failure.value = toClientError(e).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <QContainer>
    <div class="k-stack p-organizers">
      <QPageHeader :eyebrow="t('og.eyebrow')" :title="t('org.title')" :description="t('og.desc')" :breadcrumb="[{ label: t('shell.home'), href: '/' }, { label: t('org.title') }]">
        <template v-if="session.me" #actions><QButton variant="secondary" icon="send" href="#apply">{{ t('org.apply') }}</QButton></template>
      </QPageHeader>
      <QFilterBar v-model:query="query" :search-label="t('og.search')" :search-placeholder="t('og.searchPh')" :result-label="ds.state.value === 'content' ? t('og.count', { n: fa(shown.length) }) : undefined" />
      <QDataState v-if="ds.state.value !== 'content'" v-bind="ds.props.value" skeleton="cards" icon="flag" :empty-title="t('og.empty')" @retry="list.load" />
      <QEmptyState v-else-if="!shown.length" compact icon="search" :title="t('og.noMatch')" />
      <div v-else class="k-grid">
        <h2 class="q-sr">{{ t('org.title') }}</h2>
        <QOrganizerCard
          v-for="o in shown" :key="o.id" :name="o.name" :initial="Array.from(o.name)[0]" verified :verified-label="t('og.verified')"
          :rating="o.ratingSummary" :level="o.level" :href="`/organizers/${encodeURIComponent(o.slug)}`" :link-label="t('og.open')"
        />
      </div>

      <template v-if="session.me">
        <QSection id="mine" small :title="t('org.myApplications')">
          <QCard>
            <QDataState v-if="mine.error.value" state="error" @retry="mine.load" />
            <p v-else-if="!mine.data.value?.items.length" class="p-organizers-muted">{{ t('og.noMine') }}</p>
            <ul v-else class="p-organizers-list">
              <li v-for="a in mine.data.value.items" :key="a.id">
                <NameOf :id="a.organizationId" /><QBadge :tone="a.state === 'needs_info' ? 'warning' : 'neutral'">{{ stateLabel(a.state) }}</QBadge>
                <p v-if="['needs_info', 'rejected'].includes(a.state) && reviewNote(a)" class="p-organizers-note">{{ t('og.reviewer') }}: <bdi>{{ reviewNote(a) }}</bdi></p>
                <QButton v-if="a.state === 'needs_info' && answering?.id !== a.id" size="sm" variant="secondary" icon="edit" @click="answering = a">{{ t('og.answer') }}</QButton>
                <form v-if="answering?.id === a.id" class="k-stack p-organizers-note" novalidate @submit.prevent="sendAnswer">
                  <QTextField id="ap-ans" v-model="answer" :label="t('og.answerText')" required multiline :rows="3" :max-length="2000" :error="answerErr" />
                  <div class="k-row"><QButton type="submit" size="sm" :loading="busy">{{ t('og.resubmit') }}</QButton><QButton size="sm" variant="ghost" @click="answering = null">{{ t('common.cancel') }}</QButton></div>
                </form>
              </li>
            </ul>
          </QCard>
        </QSection>
        <QSection id="apply" small :title="t('org.apply')" :description="t('og.applyDesc')">
          <QCard>
            <form v-if="creating || orgCount === 0" class="k-stack p-organizers-new" novalidate @submit.prevent="createOrg">
              <h3 class="p-organizers-h">{{ t('og.newOrg') }}</h3>
              <p class="p-organizers-muted">{{ t('og.newOrgWhy') }}</p>
              <div class="p-organizers-grid">
                <QTextField id="no-name" v-model="org.name" :label="t('og.orgName')" required :max-length="80" :error="orgErrs.name" />
                <QTextField id="no-slug" v-model="org.slug" :label="t('og.orgSlug')" :hint="t('og.orgSlugHint')" required ltr :max-length="40" :error="orgErrs.slug" />
                <QTextField id="no-city" v-model="org.city" :label="t('profile.city')" :max-length="60" :error="orgErrs.city" />
              </div>
              <QTextField id="no-desc" v-model="org.description" :label="t('og.orgDesc')" multiline :rows="2" :max-length="2000" :error="orgErrs.description" />
              <div class="k-row"><QButton type="submit" variant="green" icon="plus" :loading="busy">{{ t('og.createOrg') }}</QButton><QButton v-if="orgCount" variant="ghost" @click="creating = false">{{ t('common.cancel') }}</QButton></div>
            </form>
            <form class="k-stack" novalidate @submit.prevent="submit">
              <div class="p-organizers-org">
                <ScopeSelect id="ap-org" :key="pickerKey" v-model="form.organizationId" type="organization" :label="t('org.applyOrg')" required :error="orgErr" @loaded="(n) => (orgCount = n)" />
                <QButton v-if="!creating && orgCount" variant="secondary" icon="plus" @click="creating = true">{{ t('og.newOrg') }}</QButton>
              </div>
              <QTextField id="ap-desc" v-model="form.description" :label="t('org.description')" required multiline :rows="4" :error="descErr" />
              <QTextField id="ap-exp" v-model="form.experience" :label="t('org.experience')" multiline :rows="3" :max-length="4000" :error="expErr" />
              <QAlert v-if="failure" tone="danger">{{ failure }}</QAlert>
              <div><QButton type="submit" variant="primary" icon="send" :loading="busy">{{ t('org.submit') }}</QButton></div>
            </form>
          </QCard>
        </QSection>
      </template>
    </div>
  </QContainer>
</template>

<style scoped>
.p-organizers { gap: var(--space-7); }
.p-organizers-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-sm); }
.p-organizers-list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--space-2); }
.p-organizers-note { flex-basis: 100%; margin: 0; font-size: var(--text-sm); color: var(--ink-muted); }
.p-organizers-new { padding-block-end: var(--space-5); margin-block-end: var(--space-5); border-block-end: 1px solid var(--line); }
.p-organizers-h { margin: 0; font-size: var(--text-md); font-weight: 800; }
.p-organizers-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: var(--space-4); }
.p-organizers-org { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--space-3); align-items: end; }
@media (max-width: 640px) { .p-organizers-org { grid-template-columns: minmax(0, 1fr); } }
.p-organizers-list li { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); padding-block: var(--space-2); border-block-end: 1px solid var(--line); }
</style>
