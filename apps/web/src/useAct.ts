import { ref } from 'vue';
import { useToast } from '@esp/ui';
import { toClientError } from './errors';
import { t } from './i18n';

/** Runs one server action at a time and says how it went; `after` (usually a reload) follows a success. */
export function useAct(after?: () => unknown) {
  const { push } = useToast();
  const busy = ref(false);
  async function run(fn: () => Promise<unknown>, ok: string = t('rv.done')): Promise<boolean> {
    if (busy.value) return false;
    busy.value = true;
    try {
      await fn();
      push({ tone: 'success', message: ok, duration: 4000 });
      await after?.();
      return true;
    } catch (e) {
      push({ tone: 'danger', message: toClientError(e).message });
      return false;
    } finally {
      busy.value = false;
    }
  }
  return { busy, run };
}
