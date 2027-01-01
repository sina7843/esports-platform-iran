<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { SpecialAwardSchema } from '@esp/contracts';
import { QAlert, QButton, QCard, QConfirmDialog, QDataState, QSelect, QStatusBadge, QTextField } from '@esp/ui';
import { esp05 as esp05Api, type Honor } from '../api/esp05';
import { honorLabel, t } from '../i18n';
import { can } from '../session';
import { useAct } from '../useAct';
import { useLoad } from '../useLoad';
import { contractErrors, textError } from '../validators';
import EntrantSelect from './EntrantSelect.vue';
import NameOf from './NameOf.vue';

/** END-005, AWD-003: special awards (proposed by one person, approved by another) and the event's honours with revocation. */
const esp05: typeof esp05Api = esp05Api;
const p = defineProps<{ eventId: string }>();
type Special = { _id: string; title: string; method: string; approverRole: string; justification: string; state: string; nominee: { principalId: string | null } };
const { data, error, load } = useLoad(async () => {
  const [specials, honors] = await Promise.all([esp05.specials(p.eventId), esp05.eventHonors(p.eventId)]);
  return { specials: specials.items as unknown as Special[], honors: honors.items };
});
const { busy, run } = useAct(load);
const f = reactive({ title: '', method: 'official_selection', approverRole: 'head_referee', participationId: '', principalId: '', justification: '' });
const body = () => ({ title: f.title.trim(), method: f.method, approverRole: f.approverRole, participationId: f.participationId, principalId: f.principalId || null, justification: f.justification.trim() });
const tried = ref(false);
const found = computed<Record<string, string | undefined>>(() => {
  const why = textError(f.justification, 10, 5000);
  return { ...contractErrors(SpecialAwardSchema, body()), ...(why ? { justification: why } : {}) };
});
const errs = computed(() => (tried.value ? found.value : {}));
async function propose() {
  tried.value = true;
  if (Object.keys(found.value).length) return;
  if (await run(() => esp05.proposeSpecial(p.eventId, body()), t('ea.proposed'))) { Object.assign(f, { title: '', participationId: '', principalId: '', justification: '' }); tried.value = false; }
}
const revoking = ref<Honor | null>(null);
function revoke(reason: string) {
  const id = revoking.value!.id;
  revoking.value = null;
  void run(() => esp05.revokeHonor(id, reason.trim()));
}
const opts = (keys: string[], prefix: string) => keys.map((k) => ({ value: k, label: t(`${prefix}.${k}` as never) }));
</script>

<template>
  <QDataState v-if="!data" :state="error ? 'error' : 'loading'" :error="error" skeleton="rows" @retry="load" />
  <div v-else class="k-stack">
    <QAlert tone="info">{{ t('ea.lead') }}</QAlert>
    <QCard v-if="data.specials.length" padding="none">
      <ul class="c-ea-rows">
        <li v-for="a in data.specials" :key="a._id">
          <div class="c-ea-main">
            <span><strong><bdi>{{ a.title }}</bdi></strong><template v-if="a.nominee.principalId"> — <NameOf :id="a.nominee.principalId" /></template> <QStatusBadge :state="a.state" /></span>
            <span class="c-ea-muted">{{ t(`ea.m.${a.method}` as never) }} · {{ t('ea.approver') }}: {{ t(`ea.r.${a.approverRole}` as never) }} · <bdi>{{ a.justification }}</bdi></span>
          </div>
          <span v-if="a.state === 'proposed'" class="k-row">
            <QButton size="sm" variant="green" :disabled="busy" @click="run(() => esp05.decideSpecial(a._id, true))">{{ t('evm.approve') }}</QButton>
            <QButton size="sm" variant="ghost" :disabled="busy" @click="run(() => esp05.decideSpecial(a._id, false))">{{ t('evm.reject') }}</QButton>
          </span>
        </li>
      </ul>
    </QCard>
    <QCard>
      <form class="k-stack" novalidate @submit.prevent="propose">
        <h3 class="c-ea-h">{{ t('ea.propose') }}</h3>
        <div class="c-ea-grid k-fields">
          <QTextField id="ea-t" v-model="f.title" :label="t('ea.title')" :hint="t('ea.titleHint')" :max-length="80" required :error="errs.title" />
          <EntrantSelect id="ea-p" v-model="f.participationId" :event-id="p.eventId" pick="participation" required :label="t('ea.entrant')" :error="errs.participationId" />
          <EntrantSelect id="ea-u" v-model="f.principalId" :event-id="p.eventId" pick="principal" :label="t('ea.person')" :hint="t('ea.personHint')" :error="errs.principalId" />
          <QSelect id="ea-m" v-model="f.method" :label="t('ea.method')" :options="opts(['official_selection', 'vote', 'statistics'], 'ea.m')" />
          <QSelect id="ea-r" v-model="f.approverRole" :label="t('ea.approver')" :options="opts(['head_referee', 'organizer'], 'ea.r')" />
        </div>
        <QTextField id="ea-j" v-model="f.justification" :label="t('ea.why')" multiline :rows="2" :max-length="5000" required :error="errs.justification" />
        <div><QButton type="submit" variant="green" icon="award" :loading="busy">{{ t('ea.propose') }}</QButton></div>
      </form>
    </QCard>
    <QCard v-if="data.honors.length" padding="none">
      <ul class="c-ea-rows">
        <li v-for="h in data.honors" :key="h.id">
          <span>{{ honorLabel(h.label) }} — <bdi>{{ h.team?.nameAtTime ?? h.recipients.map((x) => x.displayName).join(' / ') }}</bdi> <QStatusBadge :state="h.state" /></span>
          <span class="k-row">
            <QButton size="sm" variant="ghost" icon="shield" :href="`/verify/${h.verifyCode}`">{{ t('pl.verify') }}</QButton>
            <QButton v-if="h.state === 'active' && can('honor.revoke')" size="sm" variant="danger" :disabled="busy" @click="revoking = h">{{ t('ea.revoke') }}</QButton>
          </span>
        </li>
      </ul>
    </QCard>
  </div>
  <QConfirmDialog
    :open="!!revoking" require-reason :min-reason-length="10" :reason-label="t('evm.reason')" :title="t('ea.revoke')" :message="t('ea.revokeBody')"
    :confirm-label="t('ea.revoke')" :cancel-label="t('common.cancel')" @close="revoking = null" @confirm="revoke"
  />
</template>

<style scoped>
.c-ea-rows { margin: 0; padding: 0; list-style: none; }
.c-ea-rows > li { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); padding: var(--space-3) var(--space-4); border-block-end: 1px solid var(--line); }
.c-ea-main { display: grid; gap: var(--space-1); min-width: 0; }
.c-ea-muted { color: var(--ink-muted); font-size: var(--text-caption); }
.c-ea-h { margin: 0; font-size: var(--text-md); font-weight: 800; }
.c-ea-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr)); gap: var(--space-4); }
</style>
