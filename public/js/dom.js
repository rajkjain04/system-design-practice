// A tiny DOM helper. Everything is built with createElement and textContent (never innerHTML),
// and dynamic styles go through the CSSOM (element.style), which the strict
// Content-Security-Policy allows; style attributes and inline handlers are not used anywhere.

/**
 * h('button', { class: 'btn', onclick: fn, disabled: !ready }, 'Label', childNode, [more])
 *   class      -> className
 *   text       -> textContent
 *   style      -> an object of CSS properties, set through element.style
 *   on<event>  -> addEventListener
 *   true       -> empty attribute; null / undefined / false -> skipped
 */
/** Light or dark colours: 'system' follows the device; 'light' / 'dark' override it. */
export function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  else delete root.dataset.theme;
  // The browser bar colour: index.html has one per device scheme; a chosen theme overrides both.
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    if (!meta.dataset.original) meta.dataset.original = meta.content;
    meta.content = theme === 'light' || theme === 'dark' ? getComputedStyle(root).getPropertyValue('--bg').trim() : meta.dataset.original;
  }
}

/** The colours showing now: the chosen theme, or the device's when it is 'system'. */
export function effectiveTheme(theme) {
  if (theme === 'light' || theme === 'dark') return theme;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function h(tag, attrs, ...children) {
  const element = document.createElement(tag);
  if (attrs) {
    for (const name of Object.keys(attrs)) {
      const value = attrs[name];
      if (value === null || value === undefined || value === false) continue;
      if (name === 'class') element.className = value;
      else if (name === 'text') element.textContent = value;
      else if (name === 'style') setStyles(element, value);
      else if (name.slice(0, 2) === 'on') element.addEventListener(name.slice(2), value);
      else if (value === true) element.setAttribute(name, '');
      else element.setAttribute(name, String(value));
    }
  }
  for (const child of children) append(element, child);
  return element;
}

export function setStyles(element, styles) {
  for (const property of Object.keys(styles)) {
    if (property.slice(0, 2) === '--') element.style.setProperty(property, styles[property]);
    else element.style[property] = styles[property];
  }
}

export function append(parent, child) {
  if (child === null || child === undefined || child === false) return;
  if (Array.isArray(child)) {
    for (const item of child) append(parent, item);
    return;
  }
  parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
}

/** Replace everything inside `parent` with the given children. */
export function mount(parent, ...children) {
  parent.textContent = '';
  for (const child of children) append(parent, child);
}

/** A check box styled as a switch row: the whole row is the tap target. */
export function toggleRow(label, checked, onChange) {
  const input = h('input', { type: 'checkbox', class: 'switch' });
  input.checked = Boolean(checked);
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'toggle-row' }, h('span', { text: label }), input);
}

/** A row of mutually exclusive choices. options: [{ value, label }]. */
export function segmented(ariaLabel, options, selected, onSelect) {
  return h(
    'div',
    { class: 'seg', role: 'group', 'aria-label': ariaLabel },
    options.map((option) =>
      h('button', {
        type: 'button',
        class: option.value === selected ? 'on' : '',
        'aria-pressed': option.value === selected ? 'true' : 'false',
        text: option.label,
        onclick: () => onSelect(option.value),
      })
    )
  );
}

/** The thin stacked bar: mastered / right (learning) / mistake, with "new" as the empty track. Greens mean right. */
export function stackedBar(counts) {
  const segment = (className, count) => {
    if (!count || !counts.total) return null;
    return h('i', { class: className, style: { width: (100 * count) / counts.total + '%' } });
  };
  const label =
    counts.mastered + ' mastered, ' + counts.learning + ' right, ' + counts.mistake + ' mistakes, ' + counts.new + ' new';
  return h(
    'div',
    { class: 'bar', role: 'img', 'aria-label': label },
    segment('mastered', counts.mastered),
    segment('learning', counts.learning),
    segment('mistake', counts.mistake)
  );
}
