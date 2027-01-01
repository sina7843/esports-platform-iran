<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../i18n';
import { nameOf } from '../names';

/** Shows the name behind an internal id, linked to its page. An id the viewer may not see named stays as the id. */
const p = withDefaults(defineProps<{ id: string | null | undefined; link?: boolean }>(), { link: true });
const row = computed(() => nameOf(p.id));
</script>

<template>
  <span v-if="!id">—</span>
  <span v-else-if="id === 'system'">{{ t('name.system') }}</span>
  <RouterLink v-else-if="row && row.href && link" class="c-name" :to="row.href"><bdi>{{ row.label }}</bdi></RouterLink>
  <bdi v-else-if="row">{{ row.label }}</bdi>
  <code v-else class="q-mono q-ltr">{{ id }}</code>
</template>

<style scoped>
/* WCAG 2.5.8: a name standing alone in a table cell is still a 24 px target */
.c-name { display: inline-flex; align-items: center; min-block-size: 24px; min-inline-size: 24px; }
</style>
