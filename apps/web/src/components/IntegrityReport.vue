<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { QButton, QSelect, QTextField } from '@esp/ui';
import { esp05 } from '../api/esp05';
import { t } from '../i18n';
import { useAct } from '../useAct';
import { compact, textError } from '../validators';
import PersonField from './PersonField.vue';
import UploadField from './UploadField.vue';

/** INT-001: reports suspected cheating or misconduct for human review. The reported person is never told who reported. */
const p = defineProps<{ eventId?: string | null; matchId?: string | null; evidence?: boolean }>();
const CATS = ['cheating', 'alt_account', 'collusion', 'sabotage', 'misconduct'];
const f = reactive({ category: 'cheating', person: '', description: '', fileId: '' });
const tried = ref(false);
const errs = computed(() => compact({ person: textError(f.person, 1, 64), description: textError(f.description, 20, 5000) }));
const shown = computed(() => (tried.value ? errs.value : {}));
const { busy, run } = useAct();
async function send() {
  tried.value = true;
  if (Object.keys(errs.value).length) return;
  const ok = await run(() => esp05.reportIntegrity({
    category: f.category, eventId: p.eventId ?? null, matchId: p.matchId ?? null, subjects: [{ kind: 'principal', ref: f.person }], description: f.description.trim(), evidenceFileIds: f.fileId ? [f.fileId] : [],
  }), t('ir.sent'));
  if (ok) { Object.assign(f, { person: '', description: '', fileId: '' }); tried.value = false; }
}
</script>

<template>
  <form class="k-stack" novalidate @submit.prevent="send">
    <QSelect id="ir-c" v-model="f.category" :label="t('ir.category')" :options="CATS.map((c) => ({ value: c, label: t(`intg.cat.${c}` as never) }))" />
    <PersonField id="ir-p" v-model="f.person" :label="t('ir.person')" required :error="shown.person" />
    <QTextField id="ir-d" v-model="f.description" :label="t('ir.what')" :hint="t('ir.whatHint')" multiline :rows="3" :max-length="5000" required :error="shown.description" />
    <UploadField v-if="p.evidence && p.matchId" id="ir-f" document :label="t('room.evidence')" visibility="private" scope-type="match" :scope-id="p.matchId" retention-class="dispute_evidence" @uploaded="(x) => (f.fileId = x)" />
    <div><QButton type="submit" variant="secondary" icon="flag" :loading="busy">{{ t('ir.send') }}</QButton></div>
  </form>
</template>
