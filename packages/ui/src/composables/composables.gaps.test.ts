import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, effectScope, h, nextTick, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { clearToasts, dismissToast, pushToast, useToast } from './useToast';
import { useCountdown } from './useCountdown';
import { usePeopleBool } from './people-bool';
import { useNow } from './useNow';
import { hStep } from './navigation-dom';
import { defined, useControlled } from './inputs-field';
import { useFocusTrap } from './useFocusTrap';
import { dec, formatJalali, num, setLocale, toman, tr, localeState } from '../locale';

afterEach(() => {
  vi.useRealTimers();
  clearToasts();
  setLocale('fa', { keepDocument: true });
});

describe('useToast store', () => {
  it('assigns ids, replaces a toast pushed with the same id, dismisses and clears', () => {
    const { toasts } = useToast();
    const a = pushToast({ tone: 'success', message: 'ثبت شد' } as never);
    const b = pushToast({ tone: 'info', message: 'two' } as never);
    expect(a).not.toBe(b);
    expect(toasts.map((t) => t.id)).toEqual([a, b]);

    pushToast({ id: a, tone: 'danger', message: 'replaced' } as never);
    expect(toasts).toHaveLength(2);
    expect(toasts[0]).toMatchObject({ id: a, message: 'replaced' });

    dismissToast('missing'); // no-op
    dismissToast(a);
    expect(toasts.map((t) => t.id)).toEqual([b]);
    clearToasts();
    expect(toasts).toHaveLength(0);
  });
});

describe('useCountdown', () => {
  beforeEach(() => vi.useFakeTimers());

  it('ticks down while running, floors at 0, pauses, resets on new seconds and clears on dispose', async () => {
    const scope = effectScope();
    const secs = ref(3);
    const run = ref(true);
    const v = scope.run(() => useCountdown(() => secs.value, () => run.value))!;
    vi.advanceTimersByTime(2000);
    expect(v.value).toBe(1);
    vi.advanceTimersByTime(5000);
    expect(v.value).toBe(0);

    secs.value = 10;
    await nextTick();
    expect(v.value).toBe(10);
    run.value = false;
    await nextTick();
    vi.advanceTimersByTime(3000);
    expect(v.value).toBe(10);

    run.value = true;
    await nextTick();
    vi.advanceTimersByTime(1000);
    expect(v.value).toBe(9);
    scope.stop();
    vi.advanceTimersByTime(5000);
    expect(v.value).toBe(9);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('useNow', () => {
  beforeEach(() => vi.useFakeTimers());

  it('a fixed value freezes the clock; unfixed it ticks and the interval stops on dispose', async () => {
    vi.setSystemTime(new Date('2026-12-03T10:00:00Z'));
    const scope = effectScope();
    const fixed = ref<string | null>('2026-01-01T00:00:00Z');
    const now = scope.run(() => useNow(() => fixed.value, 1000))!;
    expect(now.value).toBe(Date.parse('2026-01-01T00:00:00Z'));
    expect(vi.getTimerCount()).toBe(0);

    fixed.value = null;
    await nextTick();
    vi.advanceTimersByTime(3000);
    expect(now.value).toBe(Date.parse('2026-12-03T10:00:03Z'));
    scope.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('usePeopleBool (controlled vs uncontrolled)', () => {
  it('uncontrolled toggles local state seeded by the default', () => {
    const changes: boolean[] = [];
    const b = usePeopleBool(() => undefined, () => true, (v) => changes.push(v));
    expect(b.value.value).toBe(true);
    b.set();
    expect(b.value.value).toBe(false);
    b.set(true);
    expect(b.value.value).toBe(true);
    expect(changes).toEqual([false, true]);
  });
  it('controlled ignores local state and only reports the requested change', () => {
    const changes: boolean[] = [];
    const b = usePeopleBool(() => false, () => true, (v) => changes.push(v));
    expect(b.value.value).toBe(false);
    b.set();
    expect(b.value.value).toBe(false); // parent did not update the prop
    expect(changes).toEqual([true]);
  });
});

describe('input helpers', () => {
  it('useControlled prefers a bound value, else the seed (false/0 count as bound)', () => {
    expect(useControlled(ref<string | null>(null), 'seed').value).toBe('seed');
    expect(useControlled(ref<boolean | null>(false), true).value).toBe(false);
    expect(useControlled(ref<number | null>(0), 5).value).toBe(0);
  });
  it('defined drops only undefined entries', () => {
    expect(defined({ a: 1, b: undefined, c: null, d: '' })).toEqual({ a: 1, c: null, d: '' });
  });
  it('hStep mirrors horizontal arrows in RTL', () => {
    expect(hStep('ArrowRight', true)).toBe(-1);
    expect(hStep('ArrowLeft', true)).toBe(1);
    expect(hStep('ArrowRight', false)).toBe(1);
    expect(hStep('ArrowLeft', false)).toBe(-1);
    expect(hStep('ArrowUp', true)).toBe(0);
  });
});

describe('useFocusTrap', () => {
  const Trap = defineComponent({
    props: { open: { type: Boolean, required: true } },
    emits: ['escape'],
    setup(props, { emit }) {
      const panel = ref<HTMLElement | null>(null);
      const onKey = useFocusTrap(panel, () => props.open, () => emit('escape'));
      return () => h('div', { ref: panel, tabindex: -1, onKeydown: onKey, 'data-testid': 'panel' }, [h('button', { id: 'first' }, 'a'), h('button', { id: 'last' }, 'b')]);
    },
  });

  it('locks scroll, wraps Tab inside the panel, closes on Escape, restores focus and scroll on release', async () => {
    // happy-dom reports no client rects, so focusables() filters everything out; give buttons a rect
    const spy = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    document.body.style.overflow = 'auto';

    const w = mount(Trap, { props: { open: true }, attachTo: document.body });
    await nextTick();
    await nextTick();
    expect(document.body.style.overflow).toBe('hidden');
    const first = w.find('#first').element as HTMLElement;
    const last = w.find('#last').element as HTMLElement;
    expect(document.activeElement).toBe(first);

    last.focus();
    await w.find('[data-testid=panel]').trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    await w.find('[data-testid=panel]').trigger('keydown', { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    await w.find('[data-testid=panel]').trigger('keydown', { key: 'Escape' });
    expect(w.emitted('escape')).toHaveLength(1);

    await w.setProps({ open: false });
    expect(document.body.style.overflow).toBe('auto');
    expect(document.activeElement).toBe(opener);
    w.unmount();
    opener.remove();
    spy.mockRestore();
  });
});

describe('locale helper edge cases', () => {
  it('unknown locales fall back to Persian and en forces Latin digits', () => {
    setLocale('de', { keepDocument: true });
    expect(localeState).toMatchObject({ locale: 'fa', digits: 'fa' });
    setLocale('en', { digits: 'fa', keepDocument: true });
    expect(localeState.digits).toBe('latn');
  });
  it('tr falls back to Persian when the English string is missing', () => {
    setLocale('en', { keepDocument: true });
    expect(tr('فقط فارسی')).toBe('فقط فارسی');
    expect(tr('فارسی', null)).toBe('فارسی');
    expect(tr('فارسی', '')).toBe('');
  });
  it('num/dec handle negatives, non-finite and tiny negatives without "-0"', () => {
    expect(num(-1234567)).toBe('-۱٬۲۳۴٬۵۶۷');
    expect(num(NaN)).toBe('');
    expect(dec(-0.001)).toBe('۰');
    expect(dec('abc')).toBe('');
    expect(dec(null)).toBe('');
    expect(dec(2, 2)).toBe('۲٫۰۰');
  });
  it('toman shows a rial remainder for negative amounts (refund/adjustment) without rounding', () => {
    expect(toman(-15)).toBe('-۱ تومان و ۵ ریال');
    expect(toman(0)).toBe('۰ تومان');
  });
  it('formatJalali returns unparseable input verbatim and supports future relative times', () => {
    expect(formatJalali('not-a-date')).toBe('not-a-date');
    expect(formatJalali('', 'date')).toBe('—');
    expect(formatJalali('2026-12-03T17:00:20Z', 'relative', { now: '2026-12-03T17:00:00Z' })).toBe('همین حالا');
    setLocale('en', { keepDocument: true });
    expect(formatJalali('2026-12-06T17:00:00Z', 'relative', { now: '2026-12-03T17:00:00Z' })).toBe('in 3 days');
  });
});
