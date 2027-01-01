<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { QTextField } from '@esp/ui';
import { esp02 } from '../api/esp02';
import { toClientError } from '../errors';
import { t } from '../i18n';
import { nameOf } from '../names';
import { clean } from '../validators';

/** Asks for a nickname and gives back the account id ('' until the person is found). A pasted account id works too. */
const p = defineProps<{ id: string; label: string; required?: boolean; error?: string | undefined; hint?: string | undefined; disabled?: boolean }>();
const model = defineModel<string>({ required: true });
const text = ref('');
const state = ref<'idle' | 'checking' | 'found' | 'missing' | 'failed'>('idle');
let timer: ReturnType<typeof setTimeout> | undefined;
let run = 0;
onBeforeUnmount(() => clearTimeout(timer));

async function find(nickname: string, mine: number) {
  try {
    const found = await esp02.player(nickname);
    if (mine !== run) return; // a newer keystroke is being looked up
    model.value = found.id;
    state.value = 'found';
  } catch (e) {
    if (mine !== run) return;
    state.value = ['NOT_FOUND', 'VALIDATION_FAILED'].includes(toClientError(e).code) ? 'missing' : 'failed';
  }
}
function onText(v: string) {
  text.value = v;
  const value = clean(v).replace(/^@/, '');
  const mine = ++run;
  clearTimeout(timer);
  const isId = /^usr_\w+$/.test(value);
  model.value = isId ? value : '';
  state.value = isId ? 'found' : value ? 'checking' : 'idle';
  if (value && !isId) timer = setTimeout(() => void find(value, mine), 350);
}
// the form set or cleared the value itself
watch(model, (v) => {
  if (!v && state.value === 'found') { text.value = ''; state.value = 'idle'; }
  if (v && !text.value) { text.value = v; state.value = 'found'; }
}, { immediate: true });
const shownText = computed(() => (/^usr_/.test(text.value) ? nameOf(text.value)?.label ?? text.value : text.value));
const message = computed(() => (state.value === 'missing' ? t('name.noPerson') : state.value === 'failed' ? t('name.loadFailed') : state.value === 'checking' ? undefined : p.error));
const note = computed(() => (state.value === 'checking' ? t('name.checking') : state.value === 'found' ? t('name.found') : p.hint ?? t('name.nickHint')));
</script>

<template>
  <QTextField
    :id="p.id" :model-value="shownText" :label="p.label" :required="p.required" :disabled="p.disabled" ltr auto-complete="off" :max-length="64"
    :hint="note" :error="message" @update:model-value="(v) => onText(v ?? '')"
  />
</template>
