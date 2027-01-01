<script setup lang="ts">
import { computed, watch } from 'vue';
import type { Permission } from '@esp/contracts';
import { QCombobox } from '@esp/ui';
import { esp02 } from '../api/esp02';
import { t } from '../i18n';
import { useLoad } from '../useLoad';

/** Picks one of my organizations, teams or events by name; the model is its id. A single choice is picked for the person. */
const p = defineProps<{ id: string; label: string; type: 'organization' | 'team' | 'event'; permission?: Permission; required?: boolean; error?: string | undefined; hint?: string | undefined; noAuto?: boolean }>();
const model = defineModel<string>({ required: true });
const emit = defineEmits<{ loaded: [count: number] }>();
const scopes = useLoad(() => esp02.scopes(p.permission));
const mine = computed(() => (scopes.data.value?.items ?? []).filter((s) => s.type === p.type));
const options = computed(() => mine.value.map((s) => ({ value: s.id, label: s.label })));
watch(() => [scopes.data.value, p.type] as const, () => {
  if (!scopes.data.value) return;
  emit('loaded', mine.value.length);
  if (!p.noAuto && !model.value && mine.value.length === 1) model.value = mine.value[0]!.id;
});
</script>

<template>
  <QCombobox
    :id="p.id" :model-value="model || null" :label="p.label" :required="p.required" :options="options" :placeholder="t('name.pick')" :empty-text="t('name.none')"
    :hint="scopes.data.value && !mine.length ? t('name.noneMine') : p.hint" :error="scopes.error.value ? t('name.loadFailed') : p.error"
    @update:model-value="(v) => (model = typeof v === 'string' ? v : '')"
  />
</template>
