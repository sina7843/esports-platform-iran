<script setup lang="ts">
import { ref } from 'vue';
import { QButton, QCard, QConfirmDialog, QDataState, QStatusBadge, fa, formatJalali } from '@esp/ui';
import { esp05 as esp05Api } from '../api/esp05';
import { t } from '../i18n';
import { useAct } from '../useAct';
import { useLoad } from '../useLoad';

/** REF-004/005: the event's sanctions, withdrawing one, and deciding an appeal (never by the person who issued it). */
const esp05: typeof esp05Api = esp05Api;
const p = defineProps<{ eventId: string }>();
type Row = { _id: string; type: string; points: number | null; until: string | null; reason: string; state: string; createdAt: string; subject: { displayName: string }; appeal: { text: string; decision: string | null } | null };
const { data, error, load } = useLoad(async () => (await esp05.sanctions({ eventId: p.eventId })).items as unknown as Row[]);
const { busy, run } = useAct(load);
const revoking = ref<Row | null>(null);
function revoke(reason: string) {
  const id = revoking.value!._id;
  revoking.value = null;
  void run(() => esp05.revokeSanction(id, reason.trim()));
}
</script>

<template>
  <QDataState v-if="!data" :state="error ? 'error' : 'loading'" :error="error" skeleton="rows" @retry="load" />
  <QCard v-else padding="none">
    <ul class="c-es-rows">
      <li v-for="s in data" :key="s._id">
        <div class="c-es-main">
          <span><strong>{{ t(`snc.type.${s.type}` as never) }}<template v-if="s.points"> · {{ fa(s.points) }}</template></strong> — <bdi>{{ s.subject.displayName }}</bdi> <QStatusBadge :state="s.state" /></span>
          <span class="c-es-muted"><bdi>{{ s.reason }}</bdi> · {{ formatJalali(s.createdAt, 'date') }}<template v-if="s.until"> · {{ t('res.until') }} {{ formatJalali(s.until) }}</template></span>
          <span v-if="s.appeal" class="c-es-muted">{{ t('case.appeal') }}: <bdi>{{ s.appeal.text }}</bdi></span>
        </div>
        <span class="k-row">
          <template v-if="s.state === 'appealed'">
            <QButton size="sm" variant="secondary" :disabled="busy" @click="run(() => esp05.decideSanctionAppeal(s._id, 'upheld'))">{{ t('es.uphold') }}</QButton>
            <QButton size="sm" variant="green" :disabled="busy" @click="run(() => esp05.decideSanctionAppeal(s._id, 'revoked'))">{{ t('es.accept') }}</QButton>
          </template>
          <QButton v-if="s.state === 'active'" size="sm" variant="ghost" :disabled="busy" @click="revoking = s">{{ t('es.revoke') }}</QButton>
        </span>
      </li>
      <li v-if="!data.length" class="c-es-muted">{{ t('es.none') }}</li>
    </ul>
  </QCard>
  <QConfirmDialog
    :open="!!revoking" require-reason :min-reason-length="5" :reason-label="t('evm.reason')" :title="t('es.revoke')" :message="revoking?.subject.displayName ?? ''"
    :confirm-label="t('es.revoke')" :cancel-label="t('common.cancel')" @close="revoking = null" @confirm="revoke"
  />
</template>

<style scoped>
.c-es-rows { margin: 0; padding: 0; list-style: none; }
.c-es-rows > li { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); padding: var(--space-3) var(--space-4); border-block-end: 1px solid var(--line); }
.c-es-main { display: grid; gap: var(--space-1); min-width: 0; }
.c-es-muted { color: var(--ink-muted); font-size: var(--text-caption); }
</style>
