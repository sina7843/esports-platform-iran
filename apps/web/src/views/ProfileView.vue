<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { QAlert, QBadge, QButton, QCard, QCheckbox, QConfirmDialog, QContainer, QDataState, QGameIdentity, QPageHeader, QSection, QSelect, QTextField, useToast } from '@esp/ui';
import type { ApiClientError } from '../api/client';
import { esp02, type GameIdentity, type GameProfile, type MyProfile, type Privacy } from '../api/esp02';
import { toClientError } from '../errors';
import { t, type MessageKey } from '../i18n';
import { useDataState } from '../useDataState';
import { useLoad } from '../useLoad';
import { clean, contractErrors, textError } from '../validators';
import { GameIdentityCreateSchema, ProfileUpdateSchema } from '@esp/contracts';
import GameSelect from '../components/GameSelect.vue';
import UploadField from '../components/UploadField.vue';
import NameOf from '../components/NameOf.vue';
import { labelOf } from '../names';

/** USR-003/004/005/007, REC-002: own profile with per-field privacy, games, looking-for-team and game identities. */
const profile = useLoad(() => esp02.myProfile());
const ids = useLoad(() => esp02.gameIdentities());
const following = useLoad(() => esp02.following());
const blocks = useLoad(() => esp02.blocks());
async function unblock(principalId: string) {
  try {
    await esp02.unblock(principalId);
    await blocks.load();
  } catch (e) {
    gidFailure.value = toClientError(e);
  }
}
const form = ref<MyProfile | null>(null);
watch(() => profile.data.value, (p) => (form.value = p ? (JSON.parse(JSON.stringify(p)) as MyProfile) : null), { immediate: true });

const privacyFields = ['realName', 'bio', 'province', 'city', 'links', 'games', 'activityHours', 'equipment'] as const;
const levels: Privacy[] = ['public', 'followers', 'private'];
const policies = ['everyone', 'followers', 'teammates', 'nobody'] as const;

const saving = ref(false);
const notice = ref('');
const failure = ref<ApiClientError | null>(null);

function addGame() {
  form.value?.games.push({ gameId: '', roles: [], declaredLevel: null, verifiedLevel: null, equipment: null, activityHours: null });
}
// a new picture is uploaded at once and becomes the avatar when the profile is saved
const avatarFileId = ref<string | null>(null);
function addLink() {
  form.value?.links.push({ label: '', url: '' });
}
function rolesText(g: GameProfile) {
  return g.roles.join('، ');
}
function setRoles(g: GameProfile, v: string) {
  g.roles = v.split(/[,،]/).map((x) => x.trim()).filter(Boolean);
}

// client-side mirror of PATCH /me/profile (ProfileUpdateSchema); empty-gameId rows are dropped, as before
const tried = ref(false);
const payload = computed(() => {
  const f = form.value;
  if (!f) return null;
  const rows = f.games.map((g, i) => ({ g, i })).filter(({ g }) => g.gameId.trim());
  return {
    rows: rows.map((r) => r.i),
    body: {
      nickname: f.nickname.trim(),
      realName: f.realName?.trim() || null,
      bio: f.bio?.trim() || null,
      province: f.province?.trim() || null,
      city: f.city?.trim() || null,
      links: f.links.map((l) => ({ label: l.label.trim(), url: clean(l.url) })),
      ...(avatarFileId.value ? { avatarFileId: avatarFileId.value } : {}),
      games: rows.map(({ g }) => ({ gameId: clean(g.gameId), roles: g.roles.map((r) => r.trim()).filter(Boolean), declaredLevel: g.declaredLevel?.trim() || null, equipment: g.equipment?.trim() || null, activityHours: g.activityHours?.trim() || null })),
      privacy: f.privacy,
      messagePolicy: f.messagePolicy,
      lookingForTeam: { active: f.lookingForTeam.active, resume: f.lookingForTeam.resume?.trim() || null, gameIds: f.lookingForTeam.gameIds },
      expectedVersion: f.version,
    },
  };
});
const errs = computed(() => (tried.value && payload.value ? contractErrors(ProfileUpdateSchema, payload.value.body) : {}));
const gameErr = (i: number, key: string) => {
  const k = payload.value?.rows.indexOf(i) ?? -1;
  if (k < 0) return undefined;
  const hit = Object.keys(errs.value).find((p) => p === `games.${k}.${key}` || p.startsWith(`games.${k}.${key}.`));
  return hit ? errs.value[hit] : undefined;
};

async function save() {
  tried.value = true;
  if (!form.value || !payload.value || saving.value) return;
  if (Object.keys(contractErrors(ProfileUpdateSchema, payload.value.body)).length) return;
  saving.value = true;
  failure.value = null;
  notice.value = '';
  try {
    const updated = await esp02.updateProfile(payload.value.body);
    profile.data.value = updated;
    avatarFileId.value = null;
    notice.value = t('profile.saved');
  } catch (e) {
    failure.value = toClientError(e); // VERSION_CONFLICT / CONFLICT (nickname taken) are shown with their message
  } finally {
    saving.value = false;
  }
}

// game identities
const gid = ref({ gameId: '', platform: '', value: '', visibility: 'public' as Privacy });
const gidFailure = ref<ApiClientError | null>(null);
const lastDisputed = ref(false);
const gidTried = ref(false);
const gidBusy = ref(false);
const gidBody = computed(() => ({ gameId: clean(gid.value.gameId), platform: clean(gid.value.platform), value: clean(gid.value.value), visibility: gid.value.visibility }));
const gidErrs = computed(() => (gidTried.value ? contractErrors(GameIdentityCreateSchema, gidBody.value) : {}));
async function addIdentity() {
  gidTried.value = true;
  if (gidBusy.value || Object.keys(contractErrors(GameIdentityCreateSchema, gidBody.value)).length) return;
  gidBusy.value = true;
  gidFailure.value = null;
  try {
    const r: GameIdentity = await esp02.addGameIdentity({ ...gidBody.value });
    lastDisputed.value = r.verification.state === 'disputed';
    gid.value = { gameId: '', platform: '', value: '', visibility: 'public' };
    gidTried.value = false;
    await ids.load();
  } catch (e) {
    gidFailure.value = toClientError(e);
  } finally {
    gidBusy.value = false;
  }
}
const editing = ref<GameIdentity | null>(null);
const edit = ref({ value: '', visibility: 'public' as Privacy });
const editErr = computed(() => (editing.value ? textError(edit.value.value, 1, 120) : undefined));
const retiring = ref<GameIdentity | null>(null);
function openEdit(g: GameIdentity) {
  editing.value = g;
  edit.value = { value: g.value, visibility: g.visibility };
  gidFailure.value = null;
}
async function gidRun(fn: () => Promise<unknown>) {
  if (gidBusy.value) return;
  gidBusy.value = true;
  gidFailure.value = null;
  try {
    await fn();
    editing.value = retiring.value = null;
    await ids.load();
  } catch (e) {
    gidFailure.value = toClientError(e);
    retiring.value = null;
  } finally {
    gidBusy.value = false;
  }
}
function retire() {
  const g = retiring.value;
  if (g) void gidRun(() => esp02.deactivateGameIdentity(g.id));
}
function saveIdentity() {
  const g = editing.value;
  if (!g || editErr.value) return;
  const value = clean(edit.value.value);
  void gidRun(() => esp02.updateGameIdentity(g.id, { ...(value !== g.value ? { value } : {}), visibility: edit.value.visibility, expectedVersion: g.version }));
}
const { push } = useToast();
watch(notice, (n) => { if (n) push({ tone: 'success', message: n, duration: 4000 }); });
const ds = useDataState({ loading: computed(() => profile.loading.value && !profile.data.value), error: profile.error });
const levelOptions = computed(() => levels.map((l) => ({ value: l, label: t(`privacy.${l}` as MessageKey) })));
const policyOptions = computed(() => policies.map((p) => ({ value: p, label: t(`msg.${p}` as MessageKey) })));
const lft = computed({ get: () => !!form.value?.lookingForTeam.active, set: (v: boolean | null) => { if (form.value) form.value.lookingForTeam.active = !!v; } });
const str = (o: Record<string, unknown>, k: string) => computed({ get: () => String(o[k] ?? ''), set: (v: string) => { o[k] = v; } });
const gidState = (s: string) => (['verified', 'pending', 'unverified', 'rejected', 'disputed'].includes(s) ? s : 'unverified') as never;
</script>

<template>
  <QContainer>
    <div class="k-stack p-profile">
      <QPageHeader compact :title="t('profile.title')" :description="t('pf.desc')">
        <template v-if="form" #actions><QButton variant="secondary" icon="eye" :href="`/players/${encodeURIComponent(form.nickname)}`">{{ t('profile.viewPublic') }}</QButton></template>
      </QPageHeader>
      <QDataState v-if="ds.state.value !== 'content' || !form" v-bind="ds.props.value" @retry="profile.load" />
      <form v-else class="k-stack p-profile" novalidate @submit.prevent="save">
        <QSection id="identity" small :title="t('pf.identity')">
          <QCard>
            <div class="p-profile-grid">
              <div class="p-profile-span"><UploadField id="avatar" :label="t('profile.avatar')" :current="form.avatarUrl" visibility="private" scope-type="site" scope-id="site" retention-class="profile_media" @uploaded="(id) => (avatarFileId = id)" /></div>
              <QTextField id="nick" v-model="form.nickname" :label="t('profile.nickname')" required :error="errs.nickname" />
              <QTextField id="rn" v-model="str(form, 'realName').value" :label="t('profile.realName')" :error="errs.realName" />
              <QTextField id="prov" v-model="str(form, 'province').value" :label="t('profile.province')" :error="errs.province" />
              <QTextField id="city" v-model="str(form, 'city').value" :label="t('profile.city')" :error="errs.city" />
              <div class="p-profile-span"><QTextField id="bio" v-model="str(form, 'bio').value" :label="t('profile.bio')" multiline :rows="3" :error="errs.bio" /></div>
              <div class="p-profile-span k-stack">
                <div v-for="(l, i) in form.links" :key="i" class="p-profile-link k-fields">
                  <QTextField :id="`ln-${i}`" v-model="l.label" :label="t('profile.linkLabel')" :max-length="40" :error="errs[`links.${i}.label`]" />
                  <QTextField :id="`lu-${i}`" v-model="l.url" :label="t('profile.linkUrl')" ltr :max-length="300" :error="errs[`links.${i}.url`]" />
                  <QButton variant="ghost" icon-only icon="trash" :aria-label="t('profile.removeLink')" @click="form.links.splice(i, 1)" />
                </div>
                <div v-if="form.links.length < 10"><QButton variant="secondary" size="sm" icon="plus" @click="addLink">{{ t('profile.addLink') }}</QButton></div>
              </div>
            </div>
          </QCard>
        </QSection>
        <QSection id="privacy" small :title="t('profile.privacy')" :description="t('pf.privacyDesc')">
          <QCard>
            <div class="p-profile-grid">
              <QSelect v-for="f in privacyFields" :id="`pv-${f}`" :key="f" v-model="form.privacy[f]" :label="t(`profile.${f}` as MessageKey)" :options="levelOptions" />
              <QSelect id="mp" v-model="form.messagePolicy" :label="t('profile.messagePolicy')" :options="policyOptions" />
            </div>
          </QCard>
        </QSection>
        <QSection id="games" small :title="t('profile.games')">
          <QCard>
            <div class="k-stack">
              <div v-for="(g, i) in form.games" :key="i" class="p-profile-game">
                <GameSelect :id="`g-${i}`" v-model="g.gameId" :label="t('profile.gameId')" :error="gameErr(i, 'gameId')" />
                <QTextField :id="`gr-${i}`" :model-value="rolesText(g)" :label="t('profile.roles')" :error="gameErr(i, 'roles')" @update:model-value="(v) => setRoles(g, v ?? '')" />
                <QTextField :id="`gl-${i}`" v-model="str(g, 'declaredLevel').value" :label="t('profile.declaredLevel')" :error="gameErr(i, 'declaredLevel')" />
                <p v-if="g.verifiedLevel" class="p-profile-muted">{{ t('profile.verifiedLevel') }}: <bdi>{{ g.verifiedLevel.value }}</bdi></p>
              </div>
              <div><QButton variant="secondary" size="sm" icon="plus" @click="addGame">{{ t('profile.addGame') }}</QButton></div>
            </div>
          </QCard>
        </QSection>
        <QSection id="lft" small :title="t('profile.lft')">
          <QCard>
            <div class="k-stack">
              <QCheckbox v-model="lft" :label="t('profile.lft')" />
              <QTextField id="resume" v-model="str(form.lookingForTeam, 'resume').value" :label="t('profile.resume')" multiline :rows="3" :error="errs['lookingForTeam.resume']" />
            </div>
          </QCard>
        </QSection>
        <!-- some contract paths (games list size, privacy) have no input of their own: never leave a refused save unexplained -->
        <QAlert v-if="tried && Object.keys(errs).length" tone="warning" role="alert">{{ t('fv.fix') }}<template v-if="errs.games"> ({{ t('profile.games') }}: {{ errs.games }})</template></QAlert>
        <QAlert v-if="failure" tone="danger">{{ failure.message }}</QAlert>
        <div><QButton type="submit" variant="primary" icon="check" :loading="saving">{{ t('profile.save') }}</QButton></div>
      </form>

      <QSection id="gid" small :title="t('gid.title')">
        <QCard>
          <div class="k-stack">
            <QDataState v-if="ids.error.value" state="error" @retry="ids.load" />
            <div v-else-if="ids.data.value?.items.length" class="k-stack">
              <div v-for="g in ids.data.value.items.filter((x) => x.active)" :key="g.id" class="k-stack">
                <QGameIdentity :game="labelOf(g.gameId)" :platform="g.platform" :value="g.value" :state="gidState(g.verification.state)" :on-edit="() => openEdit(g)" />
                <form v-if="editing?.id === g.id" class="p-profile-gid k-fields" novalidate @submit.prevent="saveIdentity">
                  <QTextField id="gid-e-val" v-model="edit.value" :label="t('gid.value')" :hint="t('gid.editHint')" ltr :max-length="120" :error="editErr" />
                  <QSelect id="gid-e-vis" v-model="edit.visibility" :label="t('profile.privacy')" :options="levelOptions" />
                  <div class="k-row">
                    <QButton type="submit" variant="primary" size="sm" :loading="gidBusy">{{ t('profile.save') }}</QButton>
                    <QButton variant="ghost" size="sm" @click="editing = null">{{ t('common.cancel') }}</QButton>
                    <QButton variant="danger" size="sm" icon="trash" @click="retiring = g">{{ t('gid.remove') }}</QButton>
                  </div>
                </form>
              </div>
            </div>
            <QAlert v-if="lastDisputed" tone="warning">{{ t('gid.disputedNote') }}</QAlert>
            <form class="p-profile-gid k-fields" novalidate @submit.prevent="addIdentity">
              <GameSelect id="gid-game" v-model="gid.gameId" :label="t('profile.gameId')" :error="gidErrs.gameId" />
              <QTextField id="gid-plat" v-model="gid.platform" :label="t('gid.platform')" ltr :error="gidErrs.platform" />
              <QTextField id="gid-val" v-model="gid.value" :label="t('gid.value')" ltr :error="gidErrs.value" />
              <QSelect id="gid-vis" v-model="gid.visibility" :label="t('profile.privacy')" :options="levelOptions" />
              <QButton type="submit" variant="green" icon="plus" :loading="gidBusy">{{ t('gid.add') }}</QButton>
            </form>
            <QAlert v-if="gidFailure" tone="danger">{{ gidFailure.message }}</QAlert>
          </div>
        </QCard>
      </QSection>

      <div class="p-profile-two">
        <QSection id="following" small :title="t('adm.following')">
          <QCard>
            <p v-if="!following.data.value?.items.length" class="p-profile-muted">—</p>
            <ul v-else class="p-profile-list"><li v-for="f in following.data.value.items" :key="f.targetType + f.targetId"><QBadge tone="neutral">{{ t(`follow.${f.targetType}` as MessageKey) }}</QBadge><bdi v-if="f.label">{{ f.label }}</bdi><NameOf v-else :id="f.targetId" /></li></ul>
          </QCard>
        </QSection>
        <QSection id="blocks" small :title="t('adm.blocks')">
          <QCard>
            <p v-if="!blocks.data.value?.items.length" class="p-profile-muted">—</p>
            <ul v-else class="p-profile-list"><li v-for="b in blocks.data.value.items" :key="b.principalId"><bdi v-if="b.nickname">{{ b.nickname }}</bdi><NameOf v-else :id="b.principalId" /><QButton variant="secondary" size="sm" @click="unblock(b.principalId)">{{ t('adm.unblock') }}</QButton></li></ul>
          </QCard>
        </QSection>
      </div>
    </div>
    <QConfirmDialog
      :open="!!retiring" :require-reason="false" icon="trash" :title="t('gid.remove')" :message="t('gid.removeBody')" :confirm-label="t('gid.remove')" :cancel-label="t('common.cancel')" :loading="gidBusy"
      @close="retiring = null" @confirm="retire"
    />
  </QContainer>
</template>

<style scoped>
.p-profile { gap: var(--space-7); }
.p-profile-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-4); }
.p-profile-span { grid-column: 1 / -1; }
.p-profile-game { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-3); padding-block-end: var(--space-4); border-block-end: 1px solid var(--line); }
.p-profile-gid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)) auto; gap: var(--space-3); }
.p-profile-link { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) auto; gap: var(--space-3); }
.p-profile-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-sm); }
.p-profile-list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--space-2); }
.p-profile-list li { display: flex; justify-content: space-between; align-items: center; gap: var(--space-3); }
.p-profile-two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--grid-gutter); align-items: start; }
@media (max-width: 960px) { .p-profile-grid, .p-profile-link, .p-profile-game, .p-profile-gid, .p-profile-two { grid-template-columns: minmax(0, 1fr); } }
</style>
