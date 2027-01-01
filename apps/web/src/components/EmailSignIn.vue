<script setup lang="ts">
import { computed, ref } from 'vue';
import { EmailLoginSchema } from '@esp/contracts';
import { QAlert, QButton, QTextField } from '@esp/ui';
import { esp02 } from '../api/esp02';
import { errorText, toClientError } from '../errors';
import { t } from '../i18n';
import { clean, contractErrors, isEmail } from '../validators';

/** USR-002: sign in with a verified e-mail and password, or get back in with a code to that e-mail when the phone is lost. */
const emit = defineEmits<{ done: []; back: [] }>();
const mode = ref<'password' | 'ask' | 'code'>('password');
const email = ref('');
const password = ref('');
const code = ref('');
const totp = ref('');
const askTotp = ref(false);
const tried = ref(false);
const busy = ref(false);
const failure = ref('');
const errs = computed<Record<string, string | undefined>>(() => {
  if (!tried.value) return {};
  const mail = isEmail(clean(email.value)) ? undefined : email.value.trim() ? t('fv.email') : t('fv.required');
  const second = askTotp.value && !totp.value.trim() ? t('fv.required') : undefined;
  if (mode.value === 'password') return { email: mail, password: contractErrors(EmailLoginSchema, { email: clean(email.value), password: password.value })['password'], totp: second };
  return { email: mail, code: mode.value === 'code' && !/^\d{4,8}$/.test(clean(code.value)) ? (code.value.trim() ? t('fv.format') : t('fv.required')) : undefined, totp: second };
});
function to(next: typeof mode.value) {
  mode.value = next;
  tried.value = askTotp.value = false;
  totp.value = code.value = failure.value = '';
}
async function submit() {
  tried.value = true;
  if (busy.value || Object.values(errs.value).some(Boolean)) return;
  busy.value = true;
  failure.value = '';
  const mail = clean(email.value), second = askTotp.value ? clean(totp.value) : undefined;
  try {
    if (mode.value === 'ask') {
      await esp02.recoveryRequest(mail);
      to('code');
      return;
    }
    await (mode.value === 'password' ? esp02.emailLogin(mail, password.value, second) : esp02.recoveryVerify(mail, clean(code.value), second));
    emit('done');
  } catch (e) {
    const err = toClientError(e);
    if (err.code === 'MFA_REQUIRED') { askTotp.value = true; tried.value = false; return; }
    failure.value = err.code === 'UNAUTHENTICATED' ? t('lg.emailWrong') : errorText(err.code);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="c-mail" novalidate @submit.prevent="submit">
    <QAlert v-if="mode === 'code'" tone="info">{{ t('lg.recoverySent') }}</QAlert>
    <QTextField id="lg-email" v-model="email" :label="t('lg.email')" required type="email" auto-complete="email" ltr :disabled="mode === 'code'" :error="errs.email" :hint="mode === 'ask' ? t('lg.recoveryHint') : undefined" />
    <QTextField v-if="mode === 'password'" id="lg-pass" v-model="password" :label="t('lg.password')" required type="password" auto-complete="current-password" ltr :error="errs.password" />
    <QTextField v-if="mode === 'code'" id="lg-code" v-model="code" :label="t('lg.code')" required input-mode="numeric" auto-complete="one-time-code" ltr :max-length="8" :error="errs.code" />
    <QTextField v-if="askTotp" id="lg-totp" v-model="totp" :label="t('lg.totp')" :hint="t('lg.totpHint')" required ltr auto-complete="one-time-code" :max-length="20" :error="errs.totp" />
    <QAlert v-if="failure" tone="danger" role="alert">{{ failure }}</QAlert>
    <QButton type="submit" variant="primary" size="lg" block chamfer :loading="busy">{{ mode === 'ask' ? t('lg.recoverySend') : t('lg.signIn') }}</QButton>
    <div class="c-mail-links">
      <QButton v-if="mode === 'password'" variant="ghost" size="sm" @click="to('ask')">{{ t('lg.forgot') }}</QButton>
      <QButton v-else variant="ghost" size="sm" @click="to('password')">{{ t('lg.withPassword') }}</QButton>
      <QButton variant="ghost" size="sm" @click="emit('back')">{{ t('lg.withPhone') }}</QButton>
    </div>
  </form>
</template>

<style scoped>
.c-mail { display: flex; flex-direction: column; gap: var(--space-5); }
.c-mail-links { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--space-2); }
</style>
