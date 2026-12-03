// Small DOM helpers shared by the Courses screens. Public plugin UI only.
export const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
export const message = error => error instanceof Error ? error.message : String(error);
export const uuid = () => crypto.randomUUID();
export const percent = value => `${Math.round(value * 100)}%`;

export const STAGE_LABEL = { new: 'New', learning: 'Learning', familiar: 'Familiar', known: 'Known' };
export const STAGE_HINT = {
  new: 'Not practised yet', learning: 'Being learned: comes back within minutes or a day', familiar: 'Remembered across days; the gaps are growing',
  known: 'Remembered across three weeks or more',
};
/** "in 10 min", "tomorrow", "in 5 days" for a time a card comes back. */
export function whenText(due, now = Date.now()) {
  const ms = due - now;
  if (ms <= 0) return 'now';
  if (ms < 90000) return 'in a minute';
  if (ms < 3600000) return `in ${Math.round(ms / 60000)} min`;
  const midnight = new Date(now); midnight.setHours(24, 0, 0, 0);
  if (due < +midnight) return `in ${Math.round(ms / 3600000)} h`;
  const days = Math.round((new Date(due).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86400000);
  return days <= 1 ? 'tomorrow' : days < 60 ? `in ${days} days` : `in ${Math.round(days / 30)} months`;
}

/** A child lifetime that ends with any parent. */
export function lifetime(...parents) {
  const controller = new AbortController();
  const live = parents.filter(Boolean);
  const abort = () => controller.abort();
  for (const parent of live) { if (parent.aborted) abort(); else parent.addEventListener('abort', abort, { once: true }); }
  const release = () => { for (const parent of live) parent.removeEventListener('abort', abort); };
  if (controller.signal.aborted) release(); else controller.signal.addEventListener('abort', release, { once: true });
  return controller;
}

const svg = body => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
export const icons = {
  courses: svg('<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v15H5.5A1.5 1.5 0 0 0 4 20.5z"/><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H13v15h5.5a1.5 1.5 0 0 1 1.5 1.5z"/><path d="M6.5 8h2M6.5 11h2M15.5 8h2"/>'),
  next: svg('<path d="M5 12h13M13 6l6 6-6 6"/>'),
  more: svg('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  words: svg('<path d="M4 7h10M4 12h7M4 17h9"/><path d="M17 9l3 8M14 17l3-8M15 14.5h4"/>'),
};

/** Helpers bound to one plugin activation. */
export function createKit(ctx) {
  function widget(handle, signal) {
    if (signal.aborted) handle.dispose(); else signal.addEventListener('abort', () => handle.dispose(), { once: true });
    return handle;
  }
  /** A host button that disables itself while its action runs. */
  function button(parent, label, action, signal, options = {}) {
    const slot = el('span', 'cr-button'); parent.append(slot);
    let pending = false, disabled = !!options.disabled;
    const handle = widget(ctx.ui.mountButton(slot, { label, size: 'sm', variant: 'outline', ...options, onClick: async () => {
      if (pending || signal.aborted || disabled) return;
      pending = true; handle.update({ disabled: true });
      try { await action(slot); } finally { pending = false; if (!signal.aborted) handle.update({ disabled }); }
    } }, { signal }), signal);
    return { slot, update(props) { if (Object.hasOwn(props, 'disabled')) disabled = props.disabled; handle.update({ ...props, disabled: pending || disabled }); }, dispose: () => handle.dispose() };
  }
  function markdown(parent, text, signal, className = 'cr-markdown') {
    const slot = el('div', className); parent.append(slot);
    return widget(ctx.ui.mountMarkdown(slot, { text: text || '' }, { signal }), signal);
  }
  function badge(parent, text, color, signal) {
    const slot = el('span', 'cr-badge'); parent.append(slot);
    return widget(ctx.ui.mountBadge(slot, { text, ...(color ? { color } : {}) }, { signal }), signal);
  }
  function field(parent, label, value, type = 'text') {
    const wrapper = el('label', 'cr-field'), input = el(type === 'textarea' ? 'textarea' : type === 'select' ? 'select' : 'input', 'cr-input');
    if (type !== 'textarea' && type !== 'select') input.type = type;
    if (type !== 'select') input.value = String(value ?? '');
    wrapper.append(el('span', 'cr-label', label), input); parent.append(wrapper); return input;
  }
  /** A modal with a heading, an error line and an action row ending in Cancel. */
  function dialog(title, parentSignal, build, closeLabel = 'Cancel') {
    let handle;
    handle = ctx.ui.openDialog({ title, content: (container, hostSignal) => {
      const scope = lifetime(parentSignal, hostSignal, ctx.signal), root = el('div', 'cr-root cr-dialog');
      const error = el('p', 'cr-error'); error.setAttribute('role', 'alert');
      root.append(el('h2', 'cr-dialog-heading', title)); container.append(root);
      const actions = el('div', 'cr-actions');
      const run = action => async () => { error.textContent = ''; try { await action(); } catch (cause) { if (!scope.signal.aborted) error.textContent = message(cause); } };
      build({ root, actions, signal: scope.signal, run, close: () => handle?.dispose() });
      root.append(error, actions); button(actions, closeLabel, () => handle?.dispose(), scope.signal, { variant: 'ghost' });
      return () => { scope.abort(); root.remove(); };
    } }, { signal: parentSignal });
    return widget(handle, parentSignal);
  }
  function menu(anchor, items, signal) {
    return ctx.ui.openMenu(anchor, { items: items.filter(Boolean) }, { signal });
  }
  return { widget, button, markdown, badge, field, dialog, menu };
}
