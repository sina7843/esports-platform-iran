<script setup lang="ts">
import { computed, watch } from 'vue';
import type { SensitiveAction } from '@esp/contracts';
import { QSelect, formatJalali } from '@esp/ui';
import { api } from '../api/client';
import { approvalLabel, t } from '../i18n';
import { useLoad } from '../useLoad';

/** Picks the independent approval of one action in one scope. Undecided ones are listed too, so it is clear what is being waited for. */
const p = defineProps<{ id: string; label: string; action: SensitiveAction; scopeId: string; required?: boolean; error?: string | undefined; hint?: string | undefined }>();
const model = defineModel<string>({ required: true });
const inbox = useLoad(() => api.myApprovals());
const mine = computed(() => (inbox.data.value?.items ?? []).filter((a) => a.action === p.action && a.scope.id === p.scopeId && ['approved', 'pending'].includes(a.state)));
const options = computed(() => mine.value.map((a) => ({
  value: a.id, disabled: a.state !== 'approved',
  label: [approvalLabel(a.state), String(a.payload['reason'] ?? '').slice(0, 60), formatJalali(a.requestedAt)].filter(Boolean).join(' · '),
})));
// the page puts the id here right after it asked for an approval
watch(model, (v) => { if (v && !mine.value.some((a) => a.id === v)) void inbox.load(); });
</script>

<template>
  <QSelect
    :id="p.id" v-model="model" :label="p.label" :required="p.required" :options="options" :placeholder="t('name.pick')"
    :hint="inbox.data.value && !mine.length ? t('name.noApproval') : p.hint" :error="inbox.error.value ? t('name.loadFailed') : p.error"
  />
</template>
