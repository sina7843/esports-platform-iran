<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { QAlert, QBadge, QButton, QCard, QCheckbox, QContainer, QDataState, QPageHeader, QSelect, QStatusBadge, QTabs, QTextField, fa, formatJalali, useToast } from '@esp/ui';
import type { ApiClientError } from '../api/client';
import { api } from '../api/client';
import { esp02 } from '../api/esp02';
import { esp03 as esp03Api } from '../api/esp03';
import { toClientError } from '../errors';
import { stateLabel, t } from '../i18n';
import { useLoad } from '../useLoad';
import { clean, compact, intError, textError, toInt } from '../validators';
import GameSelect from '../components/GameSelect.vue';
import NameOf from '../components/NameOf.vue';
import PersonField from '../components/PersonField.vue';
import ScopeSelect from '../components/ScopeSelect.vue';
/** USR-010 (account reviews, never auto-merged) and ADM-002/004 (organizer application review) for staff. */
const reviews = useLoad(() => esp02.accountReviews());
const apps = useLoad(() => esp02.organizerApplications());
const failure = ref<ApiClientError | null>(null);

const ratings = useLoad(() => esp02.ratingsForModeration());
const pendingIds = useLoad(() => esp02.pendingGameIdentities());
/** template alias (vue-tsc mis-types direct use of this import inside template arrow functions) */
const esp03: typeof esp03Api = esp03Api;
const affs = useLoad(() => esp03.pendingAffiliations());
const affNote = reactive<Record<string, string>>({});
// evidence opens through a short-lived signed link; access to the private file is checked by the server
const openEvidence = (fileId: string) => staff(async () => void window.open((await api.fileLink(fileId)).url, '_blank', 'noopener'));
const notice = ref('');
const busy = ref(false);
async function staff(fn: () => Promise<unknown>, reload?: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  failure.value = null;
  notice.value = '';
  try {
    await fn();
    notice.value = '✓';
    await reload?.();
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}
// inline message for a free-text note that is only checked once the staff member has typed something
const typed = (v: string | undefined, min: number, max: number) => (v?.trim() ? textError(v, min, max) : undefined);
const bad = (v: string | undefined, min: number, max: number) => !!textError(v, min, max);
const modReason = reactive<Record<string, string>>({});
const moderate = (id: string, action: 'hide' | 'unhide') => staff(() => esp02.moderateRating(id, action, (modReason[id] ?? '').trim()), ratings.load);
const verifyId = (id: string) => staff(() => esp02.verifyGameIdentity(id), pendingIds.load);
const level = reactive({ principalId: '', gameId: '', value: '' });
// mirror of POST /admin/players/:id/verified-level (gameId 1–64, value 1–40 or empty to clear)
const levelTried = ref(false);
const levelErrs = computed(() => (levelTried.value ? compact({ principalId: textError(level.principalId, 1, 64), gameId: textError(level.gameId, 1, 64), value: textError(level.value, 0, 40) }) : {}));
async function setLevel() {
  levelTried.value = true;
  if (busy.value || Object.keys(levelErrs.value).length) return;
  await staff(() => esp02.setVerifiedLevel(clean(level.principalId), clean(level.gameId), clean(level.value) || null));
}
const badge = reactive({ kind: 'identity', principalId: '', referenceText: '', organizationId: '', position: '' });
// mirror of POST /admin/badges (identity: referenceText 1–200; org_position: organization + position 1–60)
const badgeTried = ref(false);
const badgeErrs = computed(() => (badgeTried.value ? compact({
  principalId: textError(badge.principalId, 1, 64),
  referenceText: badge.kind === 'identity' ? textError(badge.referenceText, 1, 200) : undefined,
  organizationId: badge.kind === 'identity' ? undefined : textError(badge.organizationId, 1, 64),
  position: badge.kind === 'identity' ? undefined : textError(badge.position, 1, 60),
}) : {}));
const badges = ref<Awaited<ReturnType<typeof esp02.playerBadges>>['items']>([]);
const badgeWhy = ref('');
async function loadBadges() {
  badges.value = badge.principalId ? (await esp02.playerBadges(badge.principalId).catch(() => ({ items: [] }))).items : [];
}
watch(() => badge.principalId, () => void loadBadges());
const dropBadge = (id: string) => esp02.revokeBadge(id, badgeWhy.value.trim());
const org = reactive({ id: '', reason: '' });
const orgTried = ref(false);
const orgErrs = computed(() => (orgTried.value ? compact({ id: textError(org.id, 1, 64), reason: textError(org.reason, 5, 1000) }) : {}));
async function revokeOrganizer() {
  orgTried.value = true;
  if (busy.value || Object.keys(orgErrs.value).length) return;
  await staff(async () => { await esp02.revokeOrganizer(org.id, org.reason.trim()); Object.assign(org, { id: '', reason: '' }); orgTried.value = false; });
}
async function issueBadge() {
  badgeTried.value = true;
  if (busy.value || Object.keys(badgeErrs.value).length) return;
  await staff(() =>
    esp02.issueBadge(
      badge.kind === 'identity'
        ? { kind: 'identity', principalId: clean(badge.principalId), referenceText: badge.referenceText.trim(), expiresAt: null }
        : { kind: 'org_position', principalId: clean(badge.principalId), organizationId: clean(badge.organizationId), position: badge.position.trim(), expiresAt: null },
    ),
  );
}

const notes = reactive<Record<string, string>>({});
async function decide(id: string, decision: string, version: number) {
  if (busy.value || bad(notes[id], 3, 1000)) return;
  busy.value = true;
  failure.value = null;
  try {
    await esp02.decideReview(id, decision, (notes[id] ?? '').trim(), version);
    await reviews.load();
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}

const appForm = reactive<Record<string, { action: string; note: string; level: string; maxEvents: string; maxCapacity: string; paid: boolean }>>({});
const form = (id: string) => (appForm[id] ??= { action: 'start_review', note: '', level: 'basic', maxEvents: '2', maxCapacity: '64', paid: false });
// mirror of POST /organizers/applications/:id/review (note 1–2000; approve needs level + limits 0–1000 / 0–100000)
const appTried = reactive<Record<string, boolean>>({});
const appErrs = (id: string) => {
  if (!appTried[id]) return {} as Record<string, string>;
  const f = form(id);
  const ap = f.action === 'approve';
  return compact({ note: textError(f.note, 1, 2000), maxEvents: ap ? intError(f.maxEvents, 0, 1000) : undefined, maxCapacity: ap ? intError(f.maxCapacity, 0, 100000) : undefined });
};
async function review(id: string, version: number) {
  appTried[id] = true;
  if (busy.value || Object.keys(appErrs(id)).length) return;
  busy.value = true;
  failure.value = null;
  const f = form(id);
  const body: Record<string, unknown> = { action: f.action, note: f.note.trim(), expectedVersion: version };
  if (f.action === 'approve') Object.assign(body, { level: f.level, limits: { maxActiveEvents: toInt(f.maxEvents, 0, 1000), maxCapacityPerEvent: toInt(f.maxCapacity, 0, 100000), paidEventsAllowed: f.paid } });
  try {
    await esp02.reviewOrganizer(id, body);
    appTried[id] = false;
    await apps.load();
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}
const { push } = useToast();
watch(notice, (n) => { if (n) push({ tone: 'success', message: t('rv.done'), duration: 3000 }); });
watch(failure, (f) => { if (f) push({ tone: 'danger', message: f.message }); });
type L = { loading: { value: boolean }; error: { value: ApiClientError | null }; data: { value: { items: unknown[] } | null } };
const st = (l: L) => (l.error.value ? 'error' : !l.data.value ? 'loading' : !l.data.value.items.length ? 'empty' : 'content');
const tab = ref('accounts');
const tabs = computed(() => [
  { key: 'accounts', label: t('nav.accountReviews'), icon: 'users' as const, count: (reviews.data.value?.items ?? []).filter((r) => r.state === 'open').length },
  { key: 'ids', label: t('adm.pendingIds'), icon: 'gamepad' as const, count: pendingIds.data.value?.items.length ?? 0 },
  { key: 'levels', label: t('rv.levels'), icon: 'shield' as const },
  { key: 'ratings', label: t('adm.ratings'), icon: 'star' as const, count: ratings.data.value?.items.length ?? 0 },
  { key: 'apps', label: t('org.review'), icon: 'flag' as const, count: (apps.data.value?.items ?? []).filter((a) => !['approved', 'rejected'].includes(a.state)).length },
  { key: 'affs', label: t('evm.affReview'), icon: 'award' as const, count: affs.data.value?.items.length ?? 0 },
]);
const ACTIONS = ['start_review', 'request_info', 'approve', 'reject'].map((a) => ({ value: a, label: t(`rv.act.${a}` as never) }));
const LEVELS = ['basic', 'trusted', 'partner'].map((a) => ({ value: a, label: a }));
</script>

<template>
  <QContainer>
    <div class="k-stack p-rv">
      <QPageHeader compact :title="t('reviews.title')" :description="t('rv.lead')" :breadcrumb="[{ label: t('shell.platform_admin'), href: '/admin' }, { label: t('reviews.title') }]" />
      <QTabs v-model="tab" variant="line" overflow="scroll" :items="tabs" :aria-label="t('reviews.title')">
        <template #panel="{ item }">
          <div v-if="item.key === 'accounts'" class="k-stack">
            <QAlert tone="info">{{ t('reviews.noMerge') }}</QAlert>
            <QDataState v-if="st(reviews) !== 'content'" :state="st(reviews) as never" :error="reviews.error.value" skeleton="cards" @retry="reviews.load" />
            <div v-else class="p-rv-cards">
              <QCard v-for="r in reviews.data.value!.items" :key="r.id">
                <div class="k-stack">
                  <div class="p-rv-head"><span class="q-ltr"><bdi v-for="(p, i) in r.principals" :key="p.id">{{ i ? ' + ' : '' }}{{ p.nickname ?? p.id }}</bdi></span><QStatusBadge :state="r.state" /></div>
                  <p class="p-rv-p">{{ t('reviews.reason') }}: <bdi>{{ r.reason }}</bdi></p>
                  <p class="p-rv-muted">{{ formatJalali(r.createdAt) }}</p>
                  <template v-if="r.state === 'open'">
                    <QTextField :id="`n-${r.id}`" v-model="notes[r.id]" :label="t('org.note')" :error="typed(notes[r.id], 3, 1000)" />
                    <div class="k-row">
                      <QButton size="sm" variant="green" :disabled="busy || bad(notes[r.id], 3, 1000)" @click="decide(r.id, 'resolved_distinct', r.version)">{{ t('reviews.distinct') }}</QButton>
                      <QButton size="sm" variant="secondary" :disabled="busy || bad(notes[r.id], 3, 1000)" @click="decide(r.id, 'resolved_merged_manually', r.version)">{{ t('reviews.mergedManually') }}</QButton>
                    </div>
                  </template>
                </div>
              </QCard>
            </div>
          </div>

          <div v-else-if="item.key === 'ids'">
            <QDataState v-if="st(pendingIds) !== 'content'" :state="st(pendingIds) as never" :error="pendingIds.error.value" skeleton="rows" @retry="pendingIds.load" />
            <QCard v-else padding="none">
              <ul class="p-rv-rows">
                <li v-for="g in pendingIds.data.value!.items" :key="g.id">
                  <span><NameOf :id="g.principalId" /> · <NameOf :id="g.gameId" /> · <bdi>{{ g.platform }}</bdi> · <code class="q-mono q-ltr">{{ g.value }}</code> <QStatusBadge :state="g.verification.state" /></span>
                  <QButton v-if="g.verification.state !== 'disputed'" size="sm" variant="green" :disabled="busy" @click="verifyId(g.id)">{{ t('adm.verify') }}</QButton>
                </li>
              </ul>
            </QCard>
          </div>

          <div v-else-if="item.key === 'levels'" class="p-rv-cols">
            <QCard>
              <form class="k-stack" novalidate @submit.prevent="setLevel">
                <h2 class="h4 p-rv-p">{{ t('adm.verifyLevel') }}</h2>
                <PersonField id="vl-p" v-model="level.principalId" :label="t('adm.principal')" required :error="levelErrs.principalId" />
                <GameSelect id="vl-g" v-model="level.gameId" :label="t('adm.gameId')" required :error="levelErrs.gameId" />
                <QTextField id="vl-v" v-model="level.value" :label="t('adm.value')" :error="levelErrs.value" />
                <div><QButton type="submit" variant="green" :loading="busy">{{ t('mgmt.save') }}</QButton></div>
              </form>
            </QCard>
            <QCard>
              <form class="k-stack" novalidate @submit.prevent="issueBadge">
                <h2 class="h4 p-rv-p">{{ t('adm.badge') }}</h2>
                <QSelect id="bd-k" v-model="badge.kind" :label="t('adm.badgeKind')" :options="[{ value: 'identity', label: t('badge.identity') }, { value: 'org_position', label: t('badge.org_position') }]" />
                <PersonField id="bd-p" v-model="badge.principalId" :label="t('adm.principal')" required :error="badgeErrs.principalId" />
                <QTextField v-if="badge.kind === 'identity'" id="bd-r" v-model="badge.referenceText" :label="t('adm.reference')" required :error="badgeErrs.referenceText" />
                <template v-else>
                  <ScopeSelect id="bd-o" type="organization" v-model="badge.organizationId" :label="t('teams.orgId')" required :error="badgeErrs.organizationId" />
                  <QTextField id="bd-pos" v-model="badge.position" :label="t('teams.role')" required :error="badgeErrs.position" />
                </template>
                <div><QButton type="submit" variant="green" icon="award" :loading="busy">{{ t('adm.badge') }}</QButton></div>
              </form>
              <div v-if="badges.length" class="k-stack p-rv-held">
                <h3 class="h4 p-rv-p">{{ t('adm.heldBadges') }}</h3>
                <QTextField id="bd-why" v-model="badgeWhy" :label="t('adm.reason')" :max-length="300" />
                <ul class="p-rv-rows">
                  <li v-for="b in badges" :key="b.id">
                    <span>{{ t(`badge.${b.kind}` as never) }} · {{ formatJalali(b.issuedAt, 'date') }}<template v-if="b.revokedAt"> · {{ t('adm.badgeRevoked') }}</template></span>
                    <QButton v-if="!b.revokedAt" size="sm" variant="danger" :disabled="busy || badgeWhy.trim().length < 3" @click="staff(() => dropBadge(b.id), loadBadges)">{{ t('adm.badgeRevoke') }}</QButton>
                  </li>
                </ul>
              </div>
            </QCard>
            <QCard>
              <form class="k-stack" novalidate @submit.prevent="revokeOrganizer">
                <h2 class="h4 p-rv-p">{{ t('adm.orgRevoke') }}</h2>
                <p class="p-rv-p">{{ t('adm.orgRevokeBody') }}</p>
                <ScopeSelect id="or-o" v-model="org.id" type="organization" no-auto :label="t('teams.orgId')" required :error="orgErrs.id" />
                <QTextField id="or-r" v-model="org.reason" :label="t('adm.reason')" :max-length="1000" required :error="orgErrs.reason" />
                <div><QButton type="submit" variant="danger" :loading="busy">{{ t('adm.orgRevoke') }}</QButton></div>
              </form>
            </QCard>
          </div>

          <div v-else-if="item.key === 'ratings'">
            <QDataState v-if="st(ratings) !== 'content'" :state="st(ratings) as never" :error="ratings.error.value" skeleton="rows" @retry="ratings.load" />
            <QCard v-else padding="none">
              <ul class="p-rv-rows">
                <li v-for="r in ratings.data.value!.items" :key="r.id">
                  <div class="k-stack p-rv-grow">
                    <span><NameOf :id="r.organizationId" /> · <NameOf :id="r.eventId" /> · <QBadge tone="neutral">{{ fa(r.score) }}</QBadge> <QStatusBadge :state="r.state" /></span>
                    <p class="p-rv-p"><bdi>{{ r.comment }}</bdi></p>
                  </div>
                  <span class="k-row">
                    <QTextField :id="`mr-${r.id}`" v-model="modReason[r.id]" :label="t('adm.reason')" hide-label :placeholder="t('adm.reason')" :error="typed(modReason[r.id], 5, 1000)" />
                    <QButton size="sm" :variant="r.state === 'hidden' ? 'secondary' : 'danger'" :disabled="busy || bad(modReason[r.id], 5, 1000)" @click="moderate(r.id, r.state === 'hidden' ? 'unhide' : 'hide')">{{ r.state === 'hidden' ? t('adm.unhide') : t('adm.hide') }}</QButton>
                  </span>
                </li>
              </ul>
            </QCard>
          </div>

          <div v-else-if="item.key === 'apps'">
            <QDataState v-if="st(apps) !== 'content'" :state="st(apps) as never" :error="apps.error.value" skeleton="cards" @retry="apps.load" />
            <div v-else class="p-rv-cards">
              <QCard v-for="a in apps.data.value!.items" :key="a.id">
                <div class="k-stack">
                  <div class="p-rv-head"><NameOf :id="a.organizationId" /><QBadge tone="neutral">{{ stateLabel(a.state) }}</QBadge></div>
                  <p class="p-rv-p"><bdi>{{ a.description }}</bdi></p>
                  <form v-if="!['approved', 'rejected'].includes(a.state)" class="k-stack" novalidate @submit.prevent="review(a.id, a.version)">
                    <QSelect :id="`a-${a.id}`" v-model="form(a.id).action" :label="t('org.action')" :options="ACTIONS" />
                    <template v-if="form(a.id).action === 'approve'">
                      <QSelect :id="`l-${a.id}`" v-model="form(a.id).level" :label="t('org.level')" :options="LEVELS" />
                      <div class="p-rv-grid">
                        <QTextField :id="`me-${a.id}`" v-model="form(a.id).maxEvents" :label="t('org.maxEvents')" input-mode="numeric" ltr :error="appErrs(a.id).maxEvents" />
                        <QTextField :id="`mc-${a.id}`" v-model="form(a.id).maxCapacity" :label="t('org.maxCapacity')" input-mode="numeric" ltr :error="appErrs(a.id).maxCapacity" />
                      </div>
                      <QCheckbox :model-value="form(a.id).paid" :label="t('org.paidAllowed')" @update:model-value="(v) => (form(a.id).paid = !!v)" />
                    </template>
                    <QTextField :id="`no-${a.id}`" v-model="form(a.id).note" :label="t('org.note')" required :error="appErrs(a.id).note" />
                    <div><QButton type="submit" :variant="form(a.id).action === 'reject' ? 'danger' : 'green'" :loading="busy">{{ t('org.submit') }}</QButton></div>
                  </form>
                </div>
              </QCard>
            </div>
          </div>

          <div v-else>
            <QDataState v-if="st(affs) !== 'content'" :state="st(affs) as never" :error="affs.error.value" skeleton="cards" @retry="affs.load" />
            <div v-else class="p-rv-cards">
              <QCard v-for="a in affs.data.value!.items" :key="a.eventId">
                <div class="k-stack">
                  <RouterLink :to="`/events/${a.eventId}`" class="p-rv-link"><bdi>{{ a.name }}</bdi></RouterLink>
                  <p class="p-rv-p">{{ t(`evm.aff.${a.affiliation.kind}` as never) }}: <bdi>{{ a.affiliation.body }}</bdi></p>
                  <div><QButton size="sm" variant="ghost" icon="file" @click="openEvidence(a.affiliation.evidenceFileId)">{{ t('evm.affEvidence') }}</QButton></div>
                  <QTextField :id="`afn-${a.eventId}`" v-model="affNote[a.eventId]" :label="t('evm.reason')" :error="typed(affNote[a.eventId], 5, 1000)" />
                  <div class="k-row">
                    <QButton size="sm" variant="green" :disabled="busy || bad(affNote[a.eventId], 5, 1000)" @click="staff(() => esp03.decideAffiliation(a.eventId, 'verify', (affNote[a.eventId] ?? '').trim()), affs.load)">{{ t('evm.affVerify') }}</QButton>
                    <QButton size="sm" variant="danger" :disabled="busy || bad(affNote[a.eventId], 5, 1000)" @click="staff(() => esp03.decideAffiliation(a.eventId, 'reject', (affNote[a.eventId] ?? '').trim()), affs.load)">{{ t('evm.reject') }}</QButton>
                  </div>
                </div>
              </QCard>
            </div>
          </div>
        </template>
      </QTabs>
    </div>
  </QContainer>
</template>

<style scoped>
.p-rv-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 320px), 1fr)); gap: var(--space-4); }
.p-rv-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 360px), 1fr)); gap: var(--space-4); align-items: start; }
.p-rv-grid { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3); }
.p-rv-head { display: flex; justify-content: space-between; align-items: center; gap: var(--space-3); flex-wrap: wrap; font-weight: 800; }
.p-rv-rows { margin: 0; padding: 0; list-style: none; }
.p-rv-rows > li { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); padding: var(--space-3) var(--space-4); border-block-end: 1px solid var(--line); }
.p-rv-grow { flex: 1 1 260px; gap: var(--space-1); }
.p-rv-p { margin: 0; }
.p-rv-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-caption); }
.p-rv-link { font-weight: 800; color: var(--ink); }
</style>
