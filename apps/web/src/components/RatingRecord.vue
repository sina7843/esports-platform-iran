<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { QButton, QSection, QStatTile, fa, formatJalali } from '@esp/ui';
import { esp05 } from '../api/esp05';
import { t } from '../i18n';
import { session } from '../session';
import PersonField from './PersonField.vue';
import ScopeSelect from './ScopeSelect.vue';

/** RANK-005/008: rating and its latest changes per system, and the head-to-head record against a chosen rival. */
const p = defineProps<{ kind: 'player' | 'team'; subjectId: string }>();
type Trend = Awaited<ReturnType<typeof esp05.trend>>['items'];
const trend = ref<Trend>([]);
watch(() => p.subjectId, async (id) => { trend.value = (await esp05.trend(id).catch(() => null))?.items ?? []; }, { immediate: true });
const signed = (n: number) => (n > 0 ? `+${fa(n)}` : n < 0 ? `−${fa(-n)}` : fa(0));
const label = (s: Trend[number]['system']) => [s.mode, s.platform].filter(Boolean).join(' · ');
const num = (o: Record<string, unknown> | null, k: string) => (typeof o?.[k] === 'number' ? fa(o[k] as number) : '—');

const rival = ref('');
const duel = ref<Awaited<ReturnType<typeof esp05.headToHead>> | null>(null);
const failed = ref(false);
watch([rival, () => p.subjectId], async () => {
  duel.value = null;
  failed.value = false;
  const who = rival.value;
  if (!who || who === p.subjectId) return;
  const d = await esp05.headToHead(p.kind, p.subjectId, who).catch(() => null);
  if (who !== rival.value) return; // another rival was picked meanwhile
  duel.value = d;
  failed.value = !d;
});
const myTeams = computed(() => !!session.me?.grants.some((g) => g.scope.type === 'team' && !g.revokedAt));
</script>

<template>
  <QSection v-for="x in trend" :id="`rating-${x.system.id}`" :key="x.system.id" small :title="`${t('rr.rating')} · ${label(x.system)}`" :description="x.system.label.official ? undefined : t('rk.internal')">
    <div class="c-rr-stats">
      <QStatTile :label="t('rr.now')" :value="num(x.current, 'rating')" icon="chart" />
      <QStatTile :label="t('rk.games')" :value="num(x.current, 'games')" icon="swords" />
      <QStatTile :label="t('rr.best')" :value="fa(Math.max(...x.points.map((pt) => pt.rating)))" icon="trophy" />
    </div>
    <ul class="c-rr-list" :aria-label="t('rr.changes')">
      <li v-for="pt in x.points.slice(-5).reverse()" :key="pt.matchId + pt.at">
        <span>{{ formatJalali(pt.at, 'date') }}</span><strong :class="pt.delta < 0 ? 'c-rr-down' : 'c-rr-up'"><bdi class="q-ltr">{{ signed(pt.delta) }}</bdi></strong><span>{{ fa(pt.rating) }}</span>
        <QButton variant="ghost" size="sm" :href="`/matches/${encodeURIComponent(pt.matchId)}`">{{ t('case.match') }}</QButton>
      </li>
    </ul>
  </QSection>
  <QSection v-if="session.me && (p.kind === 'player' || myTeams)" id="h2h" small :title="t('rr.h2h')" :description="t('rr.h2hLead')">
    <PersonField v-if="p.kind === 'player'" id="h2h-p" v-model="rival" :label="t('rr.rivalPlayer')" />
    <ScopeSelect v-else id="h2h-t" v-model="rival" type="team" no-auto :label="t('rr.rivalTeam')" />
    <p v-if="failed" class="c-rr-muted" role="status">{{ t('name.loadFailed') }}</p>
    <p v-else-if="duel && !duel.played" class="c-rr-muted" role="status">{{ t('rr.never') }}</p>
    <div v-else-if="duel" class="c-rr-stats" role="status">
      <QStatTile :label="t('pl.played')" :value="fa(duel.played)" /><QStatTile :label="t('pl.wins')" :value="fa(duel.wins)" /><QStatTile :label="t('pl.losses')" :value="fa(duel.losses)" />
    </div>
  </QSection>
</template>

<style scoped>
.c-rr-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--grid-gutter); }
.c-rr-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); font-size: var(--text-sm); }
.c-rr-list li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; gap: var(--space-4); align-items: center; }
.c-rr-up { color: var(--green-text); }
.c-rr-down { color: var(--danger-text); }
.c-rr-muted { margin: 0; color: var(--ink-muted); font-size: var(--text-sm); }
@media (max-width: 640px) { .c-rr-stats { grid-template-columns: minmax(0, 1fr); } }
</style>
