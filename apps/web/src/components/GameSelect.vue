<script setup lang="ts">
import { computed } from 'vue';
import { QSelect } from '@esp/ui';
import { esp02 } from '../api/esp02';
import { t } from '../i18n';
import { useLoad } from '../useLoad';

/** Picks a catalogue game by its title; the model is the game id ('' when none). */
const p = defineProps<{ id: string; label: string; required?: boolean; error?: string | undefined; hint?: string | undefined; emptyLabel?: string }>();
const model = defineModel<string>({ required: true });
const games = useLoad(() => esp02.games({}));
const options = computed(() => {
  const list = (games.data.value?.items ?? []).map((g) => ({ value: g.id, label: g.title }));
  return model.value && games.data.value && !list.some((o) => o.value === model.value) ? [...list, { value: model.value, label: model.value }] : list;
});
</script>

<template>
  <QSelect
    :id="p.id" v-model="model" :label="p.label" :required="p.required" :hint="p.hint" :options="options"
    :placeholder="p.emptyLabel ?? t(p.required ? 'name.pickGame' : 'name.noGame')" :error="games.error.value ? t('name.loadFailed') : p.error"
  />
</template>
