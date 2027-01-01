<script setup lang="ts">
import { reactive } from 'vue';
import { QAlert, QButton, QCard, QSection, QStatusBadge, QTextField, fa, formatJalali } from '@esp/ui';
import { esp05 as esp05Api } from '../api/esp05';
import { t } from '../i18n';
import { useAct } from '../useAct';
import { useLoad } from '../useLoad';
import { textError } from '../validators';
import NameOf from './NameOf.vue';

/** REF-004/005: what I, my team or my event entry was sanctioned with, and the one appeal each sanction allows. */
const esp05: typeof esp05Api = esp05Api;
const { data, error, load } = useLoad(async () => (await esp05.mySanctions()).items);
const { busy, run } = useAct(load);
const text = reactive<Record<string, string>>({});
const tried = reactive<Record<string, boolean>>({});
function appeal(id: string) {
  tried[id] = true;
  if (!textError(text[id], 10, 5000)) void run(() => esp05.appealSanction(id, text[id]!.trim()), t('case.appealed'));
}
</script>

<template>
  <QAlert v-if="error" tone="danger">{{ error.message }}</QAlert>
  <QSection v-else-if="data?.length" id="sanctions" small :title="t('ms.title')" :description="t('ms.lead')">
    <div class="k-stack">
      <QCard v-for="s in data" :key="s.id">
        <div class="k-stack">
          <div class="c-snc-head">
            <strong>{{ t(`snc.type.${s.type}` as never) }}<template v-if="s.points"> · {{ fa(s.points) }}</template> — <bdi>{{ s.subject.displayName }}</bdi></strong>
            <QStatusBadge :state="s.state" />
          </div>
          <p class="c-snc-p" dir="auto">{{ s.reason }}</p>
          <p class="c-snc-muted">
            <span v-if="s.scope.kind !== 'platform'"><NameOf :id="s.scope.id" /> · </span>{{ formatJalali(s.createdAt, 'date') }}<span v-if="s.until"> · {{ t('res.until') }} {{ formatJalali(s.until) }}</span> · {{ t('rules.citation') }}: <bdi>{{ s.citation }}</bdi>
          </p>
          <p v-if="s.appeal" class="c-snc-muted">{{ t('case.appeal') }}: <bdi>{{ s.appeal.text }}</bdi> — {{ s.appeal.decision ? t(`ms.${s.appeal.decision}` as never) : t('ms.waiting') }}</p>
          <form v-else-if="s.state === 'active'" class="c-snc-form" novalidate @submit.prevent="appeal(s.id)">
            <QTextField :id="`ap-${s.id}`" v-model="text[s.id]" :label="t('case.appealLabel')" multiline :rows="2" :max-length="5000" :error="tried[s.id] ? textError(text[s.id], 10, 5000) : undefined" />
            <div><QButton type="submit" variant="secondary" icon="gavel" :loading="busy">{{ t('case.appeal') }}</QButton></div>
          </form>
        </div>
      </QCard>
    </div>
  </QSection>
</template>

<style scoped>
.c-snc-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); }
.c-snc-p { margin: 0; }
.c-snc-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-caption); }
.c-snc-form { display: grid; gap: var(--space-3); }
</style>
