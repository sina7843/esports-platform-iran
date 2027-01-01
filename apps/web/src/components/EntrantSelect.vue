<script setup lang="ts">
import { computed, watch } from 'vue';
import { QCombobox } from '@esp/ui';
import { esp03, type Registration } from '../api/esp03';
import { stateLabel, t } from '../i18n';
import { useLoad } from '../useLoad';

/**
 * Picks who takes part in an event by name. `pick` decides which id comes back: the registration, the participation (after
 * approval), the team, or one person of the roster. With `multiple` the model is a list. Needs `event.read_private`.
 */
const p = defineProps<{ id: string; label: string; eventId: string; pick: 'registration' | 'participation' | 'team' | 'principal'; multiple?: boolean; required?: boolean; error?: string | undefined; hint?: string | undefined }>();
const model = defineModel<string | string[]>({ required: true });
const emit = defineEmits<{ name: [label: string] }>();
const regs = useLoad(async () => {
  if (!p.eventId) return [];
  const { disciplines } = await esp03.event(p.eventId);
  return (await Promise.all(disciplines.map(async (d) => (await esp03.registrations(d.id)).items.map((x) => ({ ...x, discipline: disciplines.length > 1 ? d.name : '' }))))).flat();
});
watch(() => p.eventId, () => void regs.load());
type Row = Registration & { discipline: string };
function rowsOf(x: Row) {
  const description = [x.discipline, stateLabel(x.state)].filter(Boolean).join(' · ');
  if (p.pick === 'principal') return x.roster.map((m) => ({ value: m.principalId, label: m.displayName, description: x.displayName }));
  const value = p.pick === 'registration' ? x.id : p.pick === 'participation' ? x.participationId : x.teamId;
  return value ? [{ value, label: x.displayName, description }] : [];
}
const options = computed(() => [...new Map((regs.data.value ?? []).flatMap(rowsOf).map((o) => [o.value, o])).values()]);
watch([model, options], () => { if (typeof model.value === 'string') emit('name', options.value.find((o) => o.value === model.value)?.label ?? ''); });
</script>

<template>
  <QCombobox
    :id="p.id" :model-value="p.multiple ? model : model || null" :multiple="p.multiple" :label="p.label" :required="p.required" :options="options" :placeholder="t('name.pick')" :empty-text="t('name.none')"
    :hint="p.hint" :error="regs.error.value ? t('name.loadFailed') : p.error" @update:model-value="(v) => (model = p.multiple ? (Array.isArray(v) ? v : []) : typeof v === 'string' ? v : '')"
  />
</template>
