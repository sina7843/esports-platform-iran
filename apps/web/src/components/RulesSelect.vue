<script setup lang="ts">
import { computed, watch } from 'vue';
import { QSelect } from '@esp/ui';
import { esp02 } from '../api/esp02';
import { stateLabel, t } from '../i18n';
import { useLoad } from '../useLoad';

/** Picks a rules package of one game by title and version; the model is the package id ('' = none yet). */
const p = defineProps<{ id: string; label: string; gameId: string; error?: string | undefined; hint?: string | undefined }>();
const model = defineModel<string>({ required: true });
const rules = useLoad(async () => (p.gameId ? (await esp02.rulesList({ gameId: p.gameId })).items : []));
watch(() => p.gameId, () => void rules.load());
const options = computed(() => [{ value: '', label: '—' }, ...(rules.data.value ?? []).map((x) => ({ value: x.id, label: `${x.title} ${x.versionLabel} · ${stateLabel(x.state)}` }))]);
</script>

<template>
  <QSelect :id="p.id" v-model="model" :label="p.label" :options="options" :hint="p.gameId && rules.data.value && !rules.data.value.length ? t('name.noRules') : p.hint" :error="rules.error.value ? t('name.loadFailed') : p.error" />
</template>
