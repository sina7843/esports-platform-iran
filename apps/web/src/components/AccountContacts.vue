<script setup lang="ts">
import { computed, ref } from 'vue';
import { EmailRegisterSchema, normalizeIranMobile } from '@esp/contracts';
import { QAlert, QBadge, QButton, QCard, QDataState, QTextField, useToast } from '@esp/ui';
import { esp02 } from '../api/esp02';
import { toClientError } from '../errors';
import { t } from '../i18n';
import { useLoad } from '../useLoad';
import { clean, contractErrors } from '../validators';

/** USR-002/010: my phone number and my e-mail with its password. The server asks for a fresh code first when the session is old. */
const { push } = useToast();
const contact = useLoad(() => esp02.contact());
const open = ref<'' | 'phone' | 'email'>('');
/** form → (reauth: a code to the current phone →) confirm: a code to the new phone or e-mail */
const step = ref<'form' | 'reauth' | 'confirm'>('form');
const phone = ref('');
const email = ref('');
const password = ref('');
const code = ref('');
const tried = ref(false);
const busy = ref(false);
const failure = ref('');

const newPhone = computed(() => normalizeIranMobile(phone.value));
const phoneErr = computed(() => (tried.value && !newPhone.value ? (phone.value.trim() ? t('fv.mobile') : t('fv.required')) : undefined));
const emailErrs = computed(() => (tried.value ? contractErrors(EmailRegisterSchema, { email: email.value, password: password.value }) : {}));
const codeErr = computed(() => (tried.value && !/^\d{4,8}$/.test(clean(code.value)) ? (code.value.trim() ? t('fv.format') : t('fv.required')) : undefined));

function start(what: '' | 'phone' | 'email') {
  open.value = what;
  step.value = 'form';
  phone.value = password.value = code.value = failure.value = '';
  email.value = '';
  tried.value = false;
}
async function guard(fn: () => Promise<unknown>) {
  if (busy.value) return;
  busy.value = true;
  failure.value = '';
  try {
    await fn();
  } catch (e) {
    failure.value = toClientError(e).message;
  } finally {
    busy.value = false;
  }
}
function go(next: typeof step.value) {
  step.value = next;
  code.value = '';
  tried.value = false;
}
/** Sends the request; an old session is asked to prove the current phone first, then the same request is sent again. */
async function request() {
  try {
    await (open.value === 'phone' ? esp02.phoneChange(newPhone.value!) : esp02.setEmail(clean(email.value), password.value));
    go('confirm');
  } catch (e) {
    const err = toClientError(e);
    if (!(err.code === 'PRECONDITION_FAILED' && (err.details as { reauth?: boolean } | undefined)?.reauth)) throw e;
    await esp02.reauthRequest();
    go('reauth');
  }
}
function submit() {
  tried.value = true;
  if (step.value === 'form') {
    if (open.value === 'phone' ? phoneErr.value : Object.keys(emailErrs.value).length) return;
    return guard(request);
  }
  if (codeErr.value) return;
  const value = clean(code.value);
  if (step.value === 'reauth') return guard(async () => { await esp02.reauthVerify(value); await request(); });
  return guard(async () => {
    await (open.value === 'phone' ? esp02.phoneChangeVerify(newPhone.value!, value) : esp02.verifyEmail(value));
    push({ tone: 'success', message: t('sc.contactSaved'), duration: 4000 });
    start('');
    await contact.load();
  });
}
const codeLabel = computed(() => t(step.value === 'reauth' ? 'sc.codeCurrent' : open.value === 'phone' ? 'sc.codePhone' : 'sc.codeEmail'));
</script>

<template>
  <QCard>
    <QDataState v-if="!contact.data.value" :state="contact.error.value ? 'error' : 'loading'" :error="contact.error.value" @retry="contact.load" />
    <div v-else class="k-stack">
      <div class="c-contact-row">
        <span>{{ t('sc.phone') }}: <bdi dir="ltr">{{ contact.data.value.phone ?? '—' }}</bdi></span>
        <QButton variant="secondary" size="sm" icon="edit" @click="start(open === 'phone' ? '' : 'phone')">{{ t('sc.changePhone') }}</QButton>
      </div>
      <div class="c-contact-row">
        <span>{{ t('sc.email') }}: <bdi dir="ltr">{{ contact.data.value.email ?? '—' }}</bdi></span>
        <QBadge v-if="!contact.data.value.email" tone="warning">{{ t('sc.noEmail') }}</QBadge>
        <QButton variant="secondary" size="sm" icon="edit" @click="start(open === 'email' ? '' : 'email')">{{ contact.data.value.email ? t('sc.changeEmail') : t('sc.addEmail') }}</QButton>
      </div>
      <p class="c-contact-note">{{ t('sc.emailWhy') }}</p>
      <form v-if="open" class="c-contact-form" novalidate @submit.prevent="submit">
        <template v-if="step === 'form'">
          <QTextField v-if="open === 'phone'" id="sc-phone" v-model="phone" :label="t('sc.newPhone')" required type="tel" input-mode="tel" auto-complete="tel" ltr :error="phoneErr" />
          <template v-else>
            <QTextField id="sc-email" v-model="email" :label="t('sc.email')" required type="email" auto-complete="email" ltr :error="emailErrs.email" />
            <QTextField id="sc-pass" v-model="password" :label="t('sc.password')" :hint="t('sc.passwordHint')" required type="password" auto-complete="new-password" ltr :max-length="200" :error="emailErrs.password" />
          </template>
        </template>
        <template v-else>
          <QAlert v-if="step === 'reauth'" tone="info" icon="lock">{{ t('sc.reauthWhy') }}</QAlert>
          <QTextField id="sc-code" v-model="code" :label="codeLabel" required input-mode="numeric" auto-complete="one-time-code" ltr :max-length="8" :error="codeErr" />
        </template>
        <QAlert v-if="failure" tone="danger">{{ failure }}</QAlert>
        <div class="k-row">
          <QButton type="submit" variant="primary" :loading="busy">{{ step === 'form' ? t('sc.sendCode') : t('sc.confirmCode') }}</QButton>
          <QButton variant="ghost" @click="start('')">{{ t('sc.cancel') }}</QButton>
        </div>
      </form>
    </div>
  </QCard>
</template>

<style scoped>
.c-contact-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); }
.c-contact-row > :first-child { flex: 1 1 240px; font-weight: 700; }
.c-contact-note { margin: 0; color: var(--ink-muted); font-size: var(--text-sm); }
.c-contact-form { display: flex; flex-direction: column; gap: var(--space-4); max-inline-size: 520px; padding-block-start: var(--space-4); border-block-start: 1px solid var(--line); }
</style>
