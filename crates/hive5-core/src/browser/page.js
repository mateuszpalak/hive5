(command) => {
  const INTERACTIVE = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[role=combobox],[contenteditable=""],[contenteditable=true]';
  const SET_BY_VALUE = ['date', 'time', 'datetime-local', 'month', 'week', 'color', 'range'];
  const clean = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
  const lower = (text) => clean(text).toLowerCase();

  const all = (selector, root = document) => {
    const found = [...root.querySelectorAll(selector)];
    for (const host of root.querySelectorAll('*')) if (host.shadowRoot) found.push(...all(selector, host.shadowRoot));
    return found;
  };
  const isVisible = (element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
  };
  const names = (element) => {
    const labelledBy = (element.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean);
    const isButtonInput = element.tagName === 'INPUT' && ['submit', 'button', 'reset'].includes(element.type);
    return [
      element.getAttribute('aria-label'),
      ...labelledBy.map((id) => element.getRootNode().getElementById?.(id)?.textContent),
      ...[...(element.labels ?? [])].map((label) => label.innerText),
      isButtonInput ? element.value : null,
      element.tagName === 'SELECT' ? null : element.innerText,
      element.getAttribute('placeholder'),
      element.getAttribute('title'),
      element.getAttribute('alt'),
      element.querySelector?.('img[alt]')?.alt,
      element.getAttribute('name'),
    ]
      .map(clean)
      .filter(Boolean);
  };
  const deepest = (elements) => elements.filter((element) => !elements.some((other) => other !== element && element.contains(other)));

  const find = (target) => {
    if (target.startsWith('css=')) {
      const matches = all(target.slice(4));
      return matches.find(isVisible) ?? matches[0] ?? null;
    }
    const wanted = lower(target);
    const controls = all(INTERACTIVE).filter(isVisible);
    const exact = controls.find((element) => names(element).some((name) => lower(name) === wanted));
    if (exact) return exact;
    const partial = controls.find((element) => names(element).some((name) => lower(name).includes(wanted)));
    if (partial) return partial;
    const texts = all('body *').filter((element) => lower(element.textContent).includes(wanted) && isVisible(element) && lower(element.innerText).includes(wanted));
    return deepest(texts)[0] ?? null;
  };

  const elementAt = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };
  const belongs = (hit, element) => {
    for (let node = hit; node; node = node.parentNode ?? node.host) if (node === element) return true;
    return hit?.contains(element) || [...(element.labels ?? [])].some((label) => label.contains(hit));
  };
  const locate = (target) => {
    let element;
    try {
      element = find(target);
    } catch {
      return { error: 'is not a valid selector' };
    }
    if (!element) return { error: 'was not found on the page' };
    if (element.disabled || element.getAttribute('aria-disabled') === 'true') return { error: 'is disabled' };
    element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return { error: 'is not visible' };
    const x = (Math.max(box.left, 0) + Math.min(box.right, innerWidth)) / 2;
    const y = (Math.max(box.top, 0) + Math.min(box.bottom, innerHeight)) / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return { error: 'is outside the screen' };
    if (!belongs(elementAt(x, y), element)) return { error: 'is covered by another element' };
    return { element, x, y };
  };

  const setValue = (element, value) => {
    element.focus();
    element.value = value;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const commands = {
    locate: ({ target }) => {
      const { error, x, y } = locate(target);
      return error ? { error } : { x, y };
    },
    fill: ({ target, text }) => {
      const { error, element, x, y } = locate(target);
      if (error) return { error };
      if (element.tagName === 'SELECT') {
        const option = [...element.options].find((o) => lower(o.label) === lower(text) || o.value === text);
        if (!option) return { error: `has no option "${text}"` };
        setValue(element, option.value);
        return { done: true };
      }
      if (element.tagName === 'INPUT' && SET_BY_VALUE.includes(element.type)) {
        setValue(element, text);
        return element.value === '' && text !== '' ? { error: 'does not accept this value' } : { done: true };
      }
      if (!element.isContentEditable && !['INPUT', 'TEXTAREA'].includes(element.tagName)) return { error: 'is not a field' };
      return { x, y };
    },
    select_all: ({ target }) => {
      const element = find(target);
      if (!element) return { error: 'was not found on the page' };
      element.focus();
      if (element.select) element.select();
      else getSelection().selectAllChildren(element);
      return {};
    },
    has_text: ({ text }) => ({ found: lower(document.body?.innerText).includes(lower(text)) }),
    height: () => ({ height: Math.ceil(document.documentElement?.scrollHeight ?? 0) }),
    describe: ({ maxText, maxControls }) => ({
      title: clean(document.title).slice(0, 200),
      text: (document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim().slice(0, maxText),
      controls: all(INTERACTIVE)
        .filter(isVisible)
        .slice(0, maxControls)
        .map((element) => {
          const kind = element.getAttribute('role') ?? { A: 'link', INPUT: `field (${element.type})`, TEXTAREA: 'field (text)' }[element.tagName] ?? element.tagName.toLowerCase();
          return `${kind}: ${(names(element)[0] ?? '(no name)').slice(0, 80)}${element.disabled ? ' (disabled)' : ''}`;
        }),
    }),
  };
  return commands[command.name](command);
}
