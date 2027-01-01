<script setup lang="ts">
import { computed, watch } from 'vue';
import { QCombobox, formatJalali } from '@esp/ui';
import { esp04 } from '../api/esp04';
import { stateLabel, t } from '../i18n';
import { useLoad } from '../useLoad';

/** Picks a match of one event by its sides and time; the model is the match id. */
const p = defineProps<{ id: string; label: string; eventId: string; multiple?: boolean; required?: boolean; error?: string | undefined; hint?: string | undefined }>();
const model = defineModel<string | string[]>({ required: true });
const matches = useLoad(async () => (p.eventId ? (await esp04.schedule(p.eventId, { limit: 200 })).items : []));
watch(() => p.eventId, () => void matches.load());
const options = computed(() => (matches.data.value ?? []).map((m) => {
  const slot = m.slot?.key;
  return {
    value: m.id, label: m.sides.map((s) => s.displayName).join(' – ') || slot || m.id,
    description: [slot, m.scheduledAt ? formatJalali(m.scheduledAt) : null, stateLabel(m.state)].filter(Boolean).join(' · '),
  };
}));
</script>

<template>
  <QCombobox
    :id="p.id" :model-value="p.multiple ? model : model || null" :multiple="p.multiple" :label="p.label" :required="p.required" :options="options" :placeholder="t('name.pick')" :empty-text="t('name.none')"
    :hint="p.hint" :error="matches.error.value ? t('name.loadFailed') : p.error" @update:model-value="(v) => (model = p.multiple ? (Array.isArray(v) ? v : []) : typeof v === 'string' ? v : '')"
  />
</template>
