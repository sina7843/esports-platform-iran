<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { QAlert, QButton, QCard, QContainer, QDataState, QEmptyState, QPageHeader, QSection, QStatusBadge, QTeamCard, QTextField, formatJalali } from '@esp/ui';
import type { ApiClientError } from '../api/client';
import { esp02 } from '../api/esp02';
import { toClientError } from '../errors';
import { t, type MessageKey } from '../i18n';
import { labelOf } from '../names';
import { useDataState } from '../useDataState';
import { useLoad } from '../useLoad';
import { session } from '../session';
import { TeamCreateSchema } from '@esp/contracts';
import { clean, cleanOrNull, contractErrors } from '../validators';
import GameSelect from '../components/GameSelect.vue';
import NameOf from '../components/NameOf.vue';
import ScopeSelect from '../components/ScopeSelect.vue';

/** TEAM-001/002/003: my teams, team creation and pending invitations (membership starts only on acceptance). */
const router = useRouter();
const teams = useLoad(() => esp02.myTeams());
const invites = useLoad(() => esp02.myInvitations());
const transfers = useLoad(() => esp02.myTransfers());
const applications = useLoad(() => esp02.myApplications());
const acting = ref(false);
async function transferAct(id: string, action: 'accept' | 'decline') {
  if (acting.value) return;
  acting.value = true;
  failure.value = null;
  try {
    if (action === 'accept') await esp02.acceptTransfer(id); // TEAM-005: explicit acceptance of responsibilities
    else await esp02.transferAction(id, 'decline');
    await Promise.all([transfers.load(), teams.load()]);
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    acting.value = false;
  }
}
async function withdraw(id: string) {
  if (acting.value) return;
  acting.value = true;
  failure.value = null;
  try {
    await esp02.withdrawApplication(id);
    await applications.load();
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    acting.value = false;
  }
}
const failure = ref<ApiClientError | null>(null);
const busy = ref(false);
const form = ref({ name: '', tag: '', gameId: '', organizationId: '', city: '' });
const touched = ref(false);

// client-side mirror of POST /teams (TeamCreateSchema): tag 2-6 latin letters/digits, name 2-60, city <= 60
const body = computed(() => ({ name: form.value.name.trim(), tag: clean(form.value.tag), gameId: clean(form.value.gameId), organizationId: cleanOrNull(form.value.organizationId), city: cleanOrNull(form.value.city) }));
const errs = computed(() => (touched.value ? contractErrors(TeamCreateSchema, body.value) : {}));

async function create() {
  touched.value = true;
  if (busy.value || Object.keys(contractErrors(TeamCreateSchema, body.value)).length) return;
  busy.value = true;
  failure.value = null;
  try {
    const team = await esp02.createTeam(body.value);
    await router.push(`/teams/${team.id}`);
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}

async function decide(id: string, action: 'accept' | 'decline') {
  if (acting.value) return;
  acting.value = true;
  failure.value = null;
  try {
    await esp02.invitationAction(id, action);
    await Promise.all([invites.load(), teams.load()]);
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    acting.value = false;
  }
}
const ds = useDataState({ loading: computed(() => teams.loading.value && !teams.data.value), error: teams.error });
const pendingInvites = computed(() => (invites.data.value?.items ?? []).filter((i) => i.state === 'pending'));
const pendingTransfers = computed(() => (transfers.data.value?.items ?? []).filter((x) => x.state === 'pending'));
</script>

<template>
  <QContainer>
    <div class="k-stack p-myteams">
      <QPageHeader compact :title="t('teams.title')" :description="t('mt.desc')">
        <template #actions><QButton variant="secondary" icon="plus" href="#new">{{ t('teams.create') }}</QButton></template>
      </QPageHeader>
      <QAlert v-if="failure" tone="danger">{{ failure.message }}</QAlert>

      <QSection v-if="pendingInvites.length" id="invites" small :title="t('teams.invitations')">
        <QCard>
          <ul class="p-myteams-rows">
            <li v-for="i in pendingInvites" :key="i.id">
              <span><NameOf :id="i.teamId" /> · {{ t(`role.${i.role}` as MessageKey) }}</span>
              <span class="p-myteams-muted">{{ formatJalali(i.expiresAt) }}</span>
              <span class="k-row">
                <QButton size="sm" variant="primary" @click="decide(i.id, 'accept')">{{ t('teams.accept') }}</QButton>
                <QButton size="sm" variant="secondary" @click="decide(i.id, 'decline')">{{ t('teams.decline') }}</QButton>
              </span>
            </li>
          </ul>
        </QCard>
      </QSection>

      <QSection id="mine" small :title="t('teams.title')">
        <QDataState v-if="ds.state.value !== 'content'" v-bind="ds.props.value" skeleton="cards" @retry="teams.load" />
        <QEmptyState v-else-if="!teams.data.value?.items.length" compact icon="users" :title="t('mt.none')">
          <template #action><QButton variant="secondary" href="/recruitment">{{ t('mt.find') }}</QButton></template>
        </QEmptyState>
        <div v-else class="k-grid">
          <QTeamCard
            v-for="tm in teams.data.value.items" :key="tm.teamId" :name="tm.name" :tag="tm.tag" :initial="Array.from(tm.name)[0]"
            :games="tm.gameId ? [labelOf(tm.gameId)] : undefined" :href="`/teams/${tm.teamId}`" :footer="t(`role.${tm.role}` as MessageKey)" :on-follow-change="false"
          />
        </div>
      </QSection>

      <div class="p-myteams-two">
        <QSection id="transfers" small :title="t('mgmt.transfers')">
          <QCard>
            <p v-if="!pendingTransfers.length" class="p-myteams-muted">—</p>
            <ul v-else class="p-myteams-rows">
              <li v-for="tr in pendingTransfers" :key="tr.id">
                <NameOf :id="tr.targetId" />
                <span class="p-myteams-muted">{{ t('mgmt.responsibilities', { r: tr.responsibilities.activeRegistrations, o: tr.responsibilities.openObligations }) }}</span>
                <span v-if="session.me && tr.toPrincipalId === session.me.principal.id" class="k-row">
                  <QButton size="sm" variant="primary" @click="transferAct(tr.id, 'accept')">{{ t('mgmt.acceptTransfer') }}</QButton>
                  <QButton size="sm" variant="secondary" @click="transferAct(tr.id, 'decline')">{{ t('teams.decline') }}</QButton>
                </span>
              </li>
            </ul>
          </QCard>
        </QSection>
        <QSection id="applications" small :title="t('mgmt.myApplications')">
          <QCard>
            <p v-if="!applications.data.value?.items.length" class="p-myteams-muted">—</p>
            <ul v-else class="p-myteams-rows">
              <li v-for="a in applications.data.value.items" :key="a.id">
                <NameOf v-if="a.teamId" :id="a.teamId" link /><QStatusBadge :state="a.state" />
                <QButton v-if="!['accepted', 'rejected', 'withdrawn'].includes(a.state)" size="sm" variant="secondary" @click="withdraw(a.id)">{{ t('mgmt.withdraw') }}</QButton>
              </li>
            </ul>
          </QCard>
        </QSection>
      </div>

      <QSection id="new" small :title="t('teams.create')">
        <QCard>
          <form class="p-myteams-form" novalidate @submit.prevent="create">
            <QTextField id="t-name" v-model="form.name" :label="t('teams.name')" required :error="errs.name" />
            <QTextField id="t-tag" v-model="form.tag" :label="t('teams.tag')" required ltr :max-length="6" :error="errs.tag" />
            <GameSelect id="t-game" v-model="form.gameId" :label="t('teams.gameId')" required :error="errs.gameId" />
            <ScopeSelect id="t-org" type="organization" no-auto v-model="form.organizationId" :label="t('teams.orgId')" :error="errs.organizationId" />
            <QTextField id="t-city" v-model="form.city" :label="t('profile.city')" :error="errs.city" />
            <div class="p-myteams-span"><QButton type="submit" variant="primary" icon="plus" :loading="busy">{{ t('teams.create') }}</QButton></div>
          </form>
        </QCard>
      </QSection>
    </div>
  </QContainer>
</template>

<style scoped>
.p-myteams { gap: var(--space-7); }
.p-myteams-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-caption); }
.p-myteams-rows { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; }
.p-myteams-rows li { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); padding-block: var(--space-3); border-block-end: 1px solid var(--line); font-size: var(--text-sm); }
.p-myteams-rows li:last-child { border-block-end: 0; }
.p-myteams-two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-6); align-items: start; }
.p-myteams-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: var(--space-4); }
.p-myteams-span { grid-column: 1 / -1; }
@media (max-width: 960px) { .p-myteams-two { grid-template-columns: minmax(0, 1fr); } }
</style>
