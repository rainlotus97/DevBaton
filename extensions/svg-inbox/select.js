// Shared by the desktop card and the SVG collector. Keep the native form value,
// but use a single keyboard-accessible listbox for every visible choice.
(() => {
  'use strict';
  const triggers = new WeakMap();
  let menu, serial = 0, changing = false;
  const normalize = text => text.normalize('NFKC').toLowerCase().trim();
  const create = (tag, cls, text) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  function sync(field) {
    const trigger = triggers.get(field);
    // Keep the form value's ID distinct from the user's visible interaction target.
    const id = field.dataset.testid && field.dataset.testid + '.trigger';
    if (id && trigger.dataset.testid !== id) trigger.dataset.testid = id;
    if (!id && trigger.hasAttribute('data-testid')) trigger.removeAttribute('data-testid');
    const selected = field.options[field.selectedIndex];
    const text = selected?.label || selected?.value || '请选择';
    if (trigger.firstChild.textContent !== text) trigger.firstChild.textContent = text;
    if (trigger.disabled !== field.disabled) trigger.disabled = field.disabled;
    if (trigger.hidden !== field.hidden) trigger.hidden = field.hidden;
    const name = field.getAttribute('aria-label') || field.labels?.[0]?.textContent.trim() || text;
    if (trigger.getAttribute('aria-label') !== name) trigger.setAttribute('aria-label', name);
    trigger.title = text;
  }

  function enhance(field) {
    if (!triggers.has(field)) {
      const trigger = create('button', 'uf-select');
      trigger.type = 'button';
      trigger.dataset.select = field.id;
      trigger.setAttribute('role', 'combobox');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.setAttribute('aria-haspopup', 'listbox');
      trigger.append(create('span', 'uf-value'));
      triggers.set(field, trigger);
      trigger.addEventListener('click', () => {
        if (menu?.field === field) close(true);
        else open(field);
      });
      trigger.addEventListener('keydown', e => {
        if (menu || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
        if (['ArrowUp', 'ArrowDown', 'Enter', ' '].includes(e.key)) {
          e.preventDefault();
          open(field);
        } else if (e.key.length === 1) {
          e.preventDefault();
          open(field, e.key);
        }
      });
      field.addEventListener('change', () => sync(field));
      field.addEventListener('input', () => sync(field));
      // Assignments to select.value and selectedIndex do not emit a DOM mutation.
      for (const name of ['value', 'selectedIndex']) {
        const { get, set } = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, name);
        Object.defineProperty(field, name, { configurable: true, get, set(value) {
          set.call(this, value);
          sync(this);
        } });
      }
      field.focus = options => trigger.focus(options);
    }
    const trigger = triggers.get(field);
    if (field.nextElementSibling !== trigger) field.after(trigger);
    sync(field);
  }

  function refresh() {
    document.querySelectorAll('select:not([multiple])').forEach(enhance);
    for (const input of document.querySelectorAll('input[list], input[data-uf-list]')) {
      const id = input.getAttribute('list');
      if (id) {
        input.dataset.ufList = id;
        input.setAttribute('list', ''); // retain removeAttribute('list') semantics, suppress native UI
        input.setAttribute('role', 'combobox');
        input.setAttribute('aria-autocomplete', 'list');
        input.setAttribute('aria-expanded', 'false');
        input.autocomplete = 'off';
      } else if (id === null) {
        delete input.dataset.ufList;
        for (const attr of ['role', 'aria-autocomplete', 'aria-expanded']) input.removeAttribute(attr);
      }
    }
    if (menu && (!menu.trigger.isConnected || !menu.trigger.getClientRects().length ||
        menu.trigger.disabled || menu.trigger.closest('[inert]') || (menu.editable && !menu.field.dataset.ufList))) close();
  }

  function close(restore = false) {
    if (!menu) return;
    const { trigger, panel } = menu;
    menu = undefined;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-controls');
    trigger.removeAttribute('aria-activedescendant');
    panel.remove();
    if (restore && document.activeElement !== trigger) trigger.focus({ preventScroll: true });
  }

  function position() {
    if (!menu) return;
    const { panel, trigger } = menu;
    const rect = trigger.getBoundingClientRect();
    const space = innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const up = space < 245 && above > space;
    const width = Math.min(innerWidth - 16, Math.max(rect.width, 228));
    panel.style.width = width + 'px';
    panel.style.left = Math.max(8, Math.min(rect.left, innerWidth - width - 8)) + 'px';
    panel.style.maxHeight = Math.min(324, Math.max(0, up ? above : space)) + 'px';
    panel.style.top = up ? 'auto' : rect.bottom + 5 + 'px';
    panel.style.bottom = up ? innerHeight - rect.top + 5 + 'px' : 'auto';
  }

  function highlight(option, scroll = true) {
    const state = menu;
    if (!state || option?.getAttribute('aria-disabled') === 'true') return;
    state.active?.classList.remove('uf-active');
    state.active = option;
    if (!option) {
      state.focus.removeAttribute('aria-activedescendant');
      return;
    }
    option.classList.add('uf-active');
    state.focus.setAttribute('aria-activedescendant', option.id);
    if (scroll) {
      const bounds = state.list.getBoundingClientRect(), row = option.getBoundingClientRect();
      if (row.top < bounds.top) state.list.scrollTop -= bounds.top - row.top;
      if (row.bottom > bounds.bottom) state.list.scrollTop += row.bottom - bounds.bottom;
    }
  }

  function choose(option) {
    if (!menu || !option || option.getAttribute('aria-disabled') === 'true') return;
    const { field, editable } = menu;
    const before = field.value;
    changing = true;
    try {
      close(true);
      field.value = option.dataset.value;
      if (before !== field.value || editable) {
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
      }
    } finally { changing = false; }
  }

  function render(query) {
    const { list, field, source, editable } = menu;
    const words = normalize(query).split(/\s+/);
    const rows = [];
    let chosen;
    for (const input of source.options) {
      if (input.hidden) continue;
      const value = input.value;
      const text = editable ? value : input.label || value;
      const haystack = normalize(text + ' ' + value + ' ' + (input.dataset.detail || ''));
      if (!words.every(word => haystack.includes(word))) continue;
      const row = create('div', 'uf-option', text);
      if (input.dataset.detail) {
        const caption = create('span', 'uf-caption', input.dataset.title || text);
        caption.append(create('span', 'uf-detail', input.dataset.detail));
        row.replaceChildren(caption);
        row.title = text;
        row.setAttribute('aria-label', text);
      }
      row.id = list.id + '-' + rows.length;
      row.dataset.value = value;
      if (!editable && menu.trigger?.dataset.testid) row.dataset.testid = menu.trigger.dataset.testid + "." + value;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(field.value === value));
      if (input.disabled) row.setAttribute('aria-disabled', 'true');
      else if (field.value === value) chosen = row;
      rows.push(row);
    }
    if (editable && !rows.length) return close();
    list.replaceChildren(...(rows.length ? rows : [create('div', 'uf-empty', '未找到匹配项')]));
    menu.enabled = rows.filter(row => !row.hasAttribute('aria-disabled'));
    position();
    highlight(chosen || menu.enabled[0]);
  }

  function open(field, query = '') {
    if (changing || field.disabled || field.closest('[inert]')) return;
    if (menu?.field === field) return render(query);
    close();
    const editable = field instanceof HTMLInputElement;
    const source = editable ? document.getElementById(field.dataset.ufList) : field;
    if (!source?.options.length) return;
    const trigger = editable ? field : triggers.get(field);
    const panel = create('div', 'uf-menu'), list = create('div', 'uf-options');
    list.id = 'uf-list-' + ++serial;
    list.setAttribute('role', 'listbox');
    const name = trigger.getAttribute('aria-label') || '选项';
    list.setAttribute('aria-label', name);
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', list.id);
    let focus = trigger;
    if (!editable && (source.options.length >= 7 || query)) {
      focus = create('input', 'uf-filter');
      focus.placeholder = '筛选选项…';
      focus.autocomplete = 'off';
      focus.value = query;
      focus.setAttribute('role', 'searchbox');
      focus.setAttribute('aria-label', '筛选' + name);
      focus.setAttribute('aria-controls', list.id);
      focus.oninput = () => render(focus.value);
      panel.append(focus);
    }
    menu = { field, source, editable, trigger, panel, list, focus };
    panel.append(list);
    (trigger.closest('dialog[open]') || document.body).append(panel);
    list.onmousedown = e => e.preventDefault();
    list.onpointermove = e => {
      if (e.pointerType === 'mouse') highlight(e.target.closest('[role=option]'), false);
    };
    list.onclick = e => choose(e.target.closest('[role=option]'));
    render(query);
    if (menu && focus !== trigger) focus.focus({ preventScroll: true });
  }

  document.addEventListener('keydown', e => {
    if (!menu || e.isComposing) return;
    const { enabled, active, editable } = menu;
    const index = enabled.indexOf(active);
    if (e.key === 'Tab') return close(true);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      return close(true);
    }
    if (e.key === 'Enter' || (e.key === ' ' && e.target === menu.trigger && !editable)) {
      e.preventDefault();
      e.stopPropagation();
      return choose(active);
    }
    const target = { ArrowDown: index + 1, ArrowUp: index - 1, PageUp: index - 6, PageDown: index + 6,
      ...(!editable && { Home: 0, End: enabled.length - 1 }) }[e.key];
    if (typeof target === 'number') {
      e.preventDefault();
      e.stopPropagation();
      highlight(enabled[Math.max(0, Math.min(target, enabled.length - 1))]);
    }
  }, true);
  document.addEventListener('pointerdown', e => {
    if (menu && !menu.panel.contains(e.target) && !menu.trigger.contains(e.target)) close();
  }, true);
  for (const type of ['focusin', 'click', 'input', 'keydown']) document.addEventListener(type, event => {
    const field = event.target;
    if (!field.matches('input[data-uf-list]') || event.isComposing) return;
    if (type === 'keydown' && (menu || event.key !== 'ArrowDown')) return;
    open(field, type === 'input' ? field.value : '');
  });
  document.addEventListener('click', event => {
    const label = event.target.closest('label[for]');
    if (label && triggers.has(label.control)) {
      event.preventDefault();
      triggers.get(label.control).focus();
    }
  });
  window.addEventListener('resize', position);
  window.addEventListener('scroll', e => { if (e.target !== menu?.list) position(); }, true);
  window.addEventListener('blur', () => close());
  document.addEventListener('close', () => close(), true);
  const observer = new MutationObserver(records => {
    // React only unmounts the select it owns, not the sibling button we
    // inserted. Keep the WeakMap entry so a reinserted field reuses it.
    for (const record of records) {
      for (const node of record.removedNodes) {
        const trigger = triggers.get(node);
        if (trigger && !node.isConnected) trigger.remove();
      }
    }
    if (records.every(r => r.attributeName === 'data-testid')) {
      for (const {target} of records) if (triggers.has(target)) sync(target);
      return;
    }
    if (records.every(r => r.target.nodeType === 1 && r.target.closest('.uf-menu,.uf-select'))) return;
    refresh();
    if (menu && records.some(r => menu.source.contains(r.target))) {
      render(menu.focus instanceof HTMLInputElement ? menu.focus.value : '');
    }
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ['data-testid', 'list', 'disabled', 'hidden', 'inert', 'open', 'selected', 'value', 'label', 'aria-label'] });
  window.UIForgeSelect = { refresh, close };
  refresh();
})();
