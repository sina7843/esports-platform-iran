<script setup lang="ts">
import { ref } from 'vue';
import { QFileUpload } from '@esp/ui';
import { esp03 } from '../api/esp03';
import { toClientError } from '../errors';
import { t } from '../i18n';
import { fileProblem } from '../validators';

/** Uploads one file as soon as it is picked and hands its id to the form: a picture with a preview, or a private document (PDF or picture). */
const p = defineProps<{ id: string; label: string; current?: string | null; visibility: 'private' | 'public'; scopeType: string; scopeId: string; retentionClass: string; document?: boolean; required?: boolean; error?: string | undefined; hint?: string | undefined }>();
const emit = defineEmits<{ uploaded: [fileId: string] }>();
const TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', ...(p.document ? ['application/pdf'] : [])];
const MAX = (p.document ? 25 : 8) * 1024 * 1024; // the UPLOAD_MAX_BYTES_* defaults; the server has the last word
const file = ref<File | null>(null);
const preview = ref('');
const problem = ref<string>();
const busy = ref(false);
async function pick(files: File[]) {
  const f = files[0];
  if (!f || busy.value) return;
  const bad = fileProblem(f, TYPES, MAX);
  problem.value = bad ? t(bad === 'type' ? 'fv.fileType' : 'fv.fileSize') : undefined;
  if (bad) return;
  busy.value = true;
  try {
    const { id } = await esp03.uploadFile(f, { visibility: p.visibility, scopeType: p.scopeType, scopeId: p.scopeId, retentionClass: p.retentionClass });
    file.value = f;
    if (preview.value) URL.revokeObjectURL(preview.value);
    preview.value = p.document ? '' : URL.createObjectURL(f);
    emit('uploaded', id);
  } catch (e) {
    const err = toClientError(e);
    problem.value = err.code === 'PRECONDITION_FAILED' ? t('img.policy') : err.message; // OPS-002: documents wait for an approved retention policy
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="c-image">
    <img v-if="preview || p.current" :src="preview || p.current!" :alt="p.label" width="72" height="72" />
    <QFileUpload
      :id="p.id" :label="p.label" :required="p.required" :hint="p.hint" :types-hint="t(p.document ? 'img.docTypes' : 'img.types')" :multiple="false" :accept="TYPES.join(',')" :error="problem ?? (file ? undefined : p.error)" :disabled="busy"
      :files="file ? [{ name: file.name, size: file.size, scanState: 'clean' }] : []" @files="pick"
    />
  </div>
</template>

<style scoped>
.c-image { display: flex; align-items: flex-start; gap: var(--space-4); }
.c-image > :last-child { flex: 1; min-inline-size: 0; }
.c-image img { object-fit: cover; border-radius: var(--radius-md); border: 1px solid var(--line); }
</style>
