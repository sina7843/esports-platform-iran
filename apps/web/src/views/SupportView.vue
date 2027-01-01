<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { QAlert, QButton, QCard, QContainer, QDataState, QPageHeader, QSection, QSelect, QStatusBadge, QTextField, formatJalali, useToast } from '@esp/ui';
import type { ApiClientError } from '../api/client';
import { esp03 } from '../api/esp03';
import { esp04 } from '../api/esp04';
import { esp07 as esp07Api } from '../api/esp07';
import { toClientError } from '../errors';
import { t } from '../i18n';
import IntegrityReport from '../components/IntegrityReport.vue';
import { useDataState } from '../useDataState';
import { useLoad } from '../useLoad';
import { cleanOrNull, compact, textError } from '../validators';

/** ADM-008 requester side: open a ticket (optionally linked to my payment/match/registration), follow replies. */
const esp07: typeof esp07Api = esp07Api;
const { data, loading, error, load } = useLoad(() => esp07.myTickets());
const failure = ref<ApiClientError | null>(null);
const notice = ref('');
const f = reactive({ subject: '', text: '', category: 'other', priority: 'normal', paymentId: '', matchId: '', registrationId: '' });
// client-side mirror of POST /support/tickets (subject 3–200, text 5–4000, link ids ≤ 64)
const tried = ref(false);
const busy = ref(false);
const errs = computed(() => (tried.value ? compact({
  subject: textError(f.subject, 3, 200), text: textError(f.text, 5, 4000),
  paymentId: textError(f.paymentId, 0, 64), matchId: textError(f.matchId, 0, 64), registrationId: textError(f.registrationId, 0, 64),
}) : {}));
async function open() {
  tried.value = true;
  if (busy.value || Object.keys(errs.value).length) return;
  busy.value = true;
  failure.value = null;
  notice.value = '';
  try {
    const links = { paymentId: cleanOrNull(f.paymentId), matchId: cleanOrNull(f.matchId), registrationId: cleanOrNull(f.registrationId) };
    await esp07.openTicket({ subject: f.subject.trim(), text: f.text.trim(), category: f.category, priority: f.priority, links });
    tried.value = false;
    Object.assign(f, { subject: '', text: '', paymentId: '', matchId: '', registrationId: '' });
    notice.value = t('a7.support.opened');
    await load();
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    busy.value = false;
  }
}
const current = ref<Awaited<ReturnType<typeof esp07.ticket>> | null>(null);
const reply = ref('');
async function show(id: string) {
  failure.value = null;
  try {
    current.value = await esp07.ticket(id);
  } catch (e) {
    failure.value = toClientError(e);
  }
}
const replyErr = computed(() => (reply.value ? textError(reply.value, 1, 4000) : undefined));
const replying = ref(false);
async function send() {
  if (!current.value || replying.value || !reply.value.trim() || replyErr.value) return;
  replying.value = true;
  failure.value = null;
  try {
    await esp07.reply(current.value._id, reply.value.trim(), false);
    reply.value = '';
    await show(current.value._id);
    await load();
  } catch (e) {
    failure.value = toClientError(e);
  } finally {
    replying.value = false;
  }
}
/** what a ticket may point at: only the person's own payments, matches and registrations */
const own = useLoad(async () => {
  const or = <T,>(p: Promise<{ items: T[] }>) => p.then((x) => x.items, () => [] as T[]);
  const [orders, calendar, regs] = await Promise.all([or(esp03.myOrders()), or(esp04.calendar()), or(esp03.myRegistrations())]);
  return {
    payments: orders.flatMap((o) => o.payments.map((p) => ({ value: p.id, label: [o.items[0]?.description ?? o.receiptNo ?? o.id, formatJalali(o.createdAt, 'date')].join(' · ') }))),
    matches: calendar.map((m) => ({ value: m.matchId, label: [m.sides.join(' – '), formatJalali(m.scheduledAt)].join(' · ') })),
    registrations: regs.map((r) => ({ value: r.id, label: [r.displayName, r.trackingCode].join(' · ') })),
  };
});
const CATS = ['account', 'payment', 'registration', 'match', 'result', 'content', 'technical', 'other'];
const { push } = useToast();
watch(notice, (n) => { if (n) push({ tone: 'success', message: n, duration: 4000 }); });
const ds = useDataState({ loading: computed(() => loading.value && !data.value), error, empty: () => !!data.value && !data.value.items.length });
// a broken-link report from the not-found page arrives as ?topic=broken-link&path=…
const route = useRoute();
if (route.query['topic'] === 'broken-link') {
  f.category = 'technical';
  f.subject = t('su.broken');
  f.text = `${t('su.brokenPath')} ${String(route.query['path'] ?? '')}${route.query['ref'] ? `\n${t('su.brokenRef')} ${String(route.query['ref'])}` : ''}`;
}
</script>

<template>
  <QContainer>
    <div class="k-stack p-sup">
      <QPageHeader compact :title="t('a7.support.title')" :description="t('a7.support.lead')" />
      <QAlert v-if="failure" tone="danger">{{ failure.message }}</QAlert>
      <div class="p-sup-grid">
        <div class="k-stack p-sup-col">
          <QSection id="mine" small :title="t('a7.support.mine')">
            <QDataState v-if="ds.state.value !== 'content' || !data" v-bind="ds.props.value" skeleton="rows" icon="inbox" :empty-title="t('su.none')" @retry="load" />
            <QCard v-else padding="none">
              <ul class="p-sup-list">
                <li v-for="x in data.items" :key="x._id">
                  <button type="button" class="p-sup-item" :aria-current="current?._id === x._id ? 'true' : undefined" @click="show(x._id)">
                    <strong><bdi>{{ x.subject }}</bdi></strong>
                    <span class="p-sup-meta"><QStatusBadge :state="x.state" machine="ticket" /> {{ t(`a7.cat.${x.category}` as never) }} · {{ formatJalali(x.updatedAt) }}</span>
                  </button>
                </li>
              </ul>
            </QCard>
          </QSection>
          <QCard v-if="current" aria-live="polite">
            <div class="k-stack">
              <div class="p-sup-head"><h2 class="h4 p-sup-h"><bdi>{{ current.subject }}</bdi></h2><QStatusBadge :state="current.state" machine="ticket" /></div>
              <p class="p-sup-meta">{{ t('a7.support.sla') }}: {{ formatJalali(current.slaDueAt) }}</p>
              <ol class="p-sup-thread">
                <li v-for="(m, i) in current.messages" :key="i"><span class="p-sup-meta">{{ formatJalali(m.at) }}</span><p dir="auto">{{ m.text }}</p></li>
              </ol>
              <form v-if="current.state !== 'closed'" class="p-sup-reply" novalidate @submit.prevent="send">
                <QTextField id="st-reply" v-model="reply" :label="t('a7.support.reply')" hide-label multiline :rows="2" :max-length="4000" :error="replyErr" />
                <QButton type="submit" variant="green" icon="send" :loading="replying" :disabled="!reply.trim() || !!replyErr">{{ t('a7.support.reply') }}</QButton>
              </form>
            </div>
          </QCard>
        </div>
        <div class="k-stack p-sup-col">
        <QSection id="new" small :title="t('a7.support.new')">
          <QCard>
            <form class="k-stack" novalidate @submit.prevent="open">
              <QTextField id="st-s" v-model="f.subject" :label="t('a7.support.subject')" :max-length="200" required :error="errs.subject" />
              <QSelect id="st-c" v-model="f.category" :label="t('a7.support.category')" :options="CATS.map((c) => ({ value: c, label: t(`a7.cat.${c}` as never) }))" />
              <QSelect id="st-p" v-model="f.priority" :label="t('a7.priority')" :hint="t('a7.support.prioHint')" :options="['low', 'normal', 'high'].map((p) => ({ value: p, label: t(`a7.prio.${p}` as never) }))" />
              <QTextField id="st-t" v-model="f.text" :label="t('a7.support.text')" multiline :rows="4" :max-length="4000" required :error="errs.text" />
              <details class="p-sup-more" :open="!!(errs.paymentId || errs.matchId || errs.registrationId) || undefined">
                <summary>{{ t('a7.support.links') }}</summary>
                <div class="k-stack">
                  <QSelect id="st-pay" v-model="f.paymentId" :label="t('a7.support.payment')" :placeholder="t('name.optional')" :options="own.data.value?.payments ?? []" :error="errs.paymentId" />
                  <QSelect id="st-m" v-model="f.matchId" :label="t('a7.support.match')" :placeholder="t('name.optional')" :options="own.data.value?.matches ?? []" :error="errs.matchId" />
                  <QSelect id="st-r" v-model="f.registrationId" :label="t('a7.support.registration')" :placeholder="t('name.optional')" :options="own.data.value?.registrations ?? []" :error="errs.registrationId" />
                </div>
              </details>
              <div><QButton type="submit" variant="primary" icon="send" :loading="busy">{{ t('a7.support.send') }}</QButton></div>
            </form>
          </QCard>
        </QSection>
        <QSection id="integrity" small :title="t('ir.title')" :description="t('ir.lead')"><QCard><IntegrityReport /></QCard></QSection>
        </div>
      </div>
    </div>
  </QContainer>
</template>

<style scoped>
.p-sup { gap: var(--space-6); }
.p-sup-grid { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: var(--space-6); align-items: start; }
.p-sup-col { gap: var(--space-6); }
.p-sup-list { margin: 0; padding: 0; list-style: none; }
.p-sup-item { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-1); inline-size: 100%; padding: var(--space-3) var(--space-4); border: 0; border-block-end: 1px solid var(--line); background: transparent; color: var(--ink); font: inherit; text-align: start; cursor: pointer; min-block-size: 56px; }
.p-sup-item:hover { background: var(--surface-hover); }
.p-sup-item[aria-current='true'] { background: var(--green-soft); }
.p-sup-meta { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); margin: 0; font-size: var(--text-caption); color: var(--ink-subtle); }
.p-sup-head { display: flex; justify-content: space-between; align-items: center; gap: var(--space-3); }
.p-sup-h { margin: 0; }
.p-sup-thread { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--space-3); }
.p-sup-thread li { padding: var(--space-3); border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--surface-sunken); }
.p-sup-thread p { margin: var(--space-1) 0 0; white-space: pre-wrap; }
.p-sup-reply { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--space-3); align-items: end; }
.p-sup-more summary { cursor: pointer; min-block-size: 44px; display: flex; align-items: center; font-weight: 700; color: var(--green-text); }
@media (max-width: 1200px) { .p-sup-grid { grid-template-columns: minmax(0, 1fr); } }
</style>
