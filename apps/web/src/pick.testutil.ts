import type { Component } from 'vue';
import type { VueWrapper } from '@vue/test-utils';
import { flushPromises } from '@vue/test-utils';
import { QCombobox, QSelect } from '@esp/ui';

/** Chooses a value in the select or combobox with this element id, as the person would from its list. */
export async function pick(w: VueWrapper, selector: string, value: string | string[]): Promise<void> {
  const id = selector.replace('#', '');
  const fields = [QCombobox, QSelect].flatMap((c) => w.findAllComponents(c as Component) as VueWrapper[]);
  const field = fields.find((c) => (c.props() as { id?: string }).id === id);
  if (!field) throw new Error(`no select with id ${id}`);
  field.vm.$emit('update:modelValue', value);
  await flushPromises();
}
