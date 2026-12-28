// Text field with suggestions (ARIA combobox pattern).

let count = 0;

/**
 * @param {HTMLInputElement} input
 * @param {(text: string) => Promise<{label: string, hint?: string, value: any}[]>} search
 * @returns {{ get(): any, set(label: string, value: any): void }}
 */
export function combobox(input, search) {
  const list = document.createElement('ul');
  list.className = 'options';
  list.id = `options-${++count}`;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Suggestions');
  list.hidden = true;
  input.after(list);
  for (const [name, value] of Object.entries({ role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': list.id })) {
    input.setAttribute(name, value);
  }

  let chosen = null;
  let options = [];
  let active = -1;
  let timer = 0;
  let request = 0;

  const close = () => {
    clearTimeout(timer);
    request++; // ignore answers still on their way
    list.hidden = true;
    active = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };

  const choose = (index) => {
    input.value = options[index].label;
    chosen = options[index].value;
    close();
  };

  const highlight = (index) => {
    active = index;
    [...list.children].forEach((item, i) => {
      item.setAttribute('aria-selected', String(i === index));
      if (i === index) {
        item.scrollIntoView({ block: 'nearest' });
        input.setAttribute('aria-activedescendant', item.id);
      }
    });
  };

  const show = (found, message) => {
    options = found;
    active = -1;
    input.removeAttribute('aria-activedescendant');
    list.replaceChildren(...(found.length ? found : [{ label: message }]).map((option, i) => {
      const item = document.createElement('li');
      item.id = `${list.id}-${i}`;
      item.append(option.label);
      if (option.hint) {
        const hint = document.createElement('small');
        hint.textContent = option.hint;
        item.append(hint);
      }
      if (found.length) {
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', 'false');
        item.addEventListener('click', () => choose(i));
      } else {
        item.className = 'is-message';
      }
      return item;
    }));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };

  // Keep focus in the field while clicking a suggestion.
  list.addEventListener('mousedown', (event) => event.preventDefault());

  input.addEventListener('input', () => {
    chosen = null;
    const text = input.value.trim();
    if (text.length < 2) return close();
    clearTimeout(timer);
    const current = ++request;
    timer = setTimeout(async () => {
      try {
        const found = await search(text);
        if (current === request) show(found, 'Nothing found. Check the spelling.');
      } catch (error) {
        if (current === request) show([], error.message);
      }
    }, 220);
  });

  input.addEventListener('keydown', (event) => {
    if (list.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault(); // close the suggestions, not the dialog
      event.stopPropagation();
      close();
    } else if (options.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      highlight((active + step + options.length + (active < 0 && step < 0 ? 1 : 0)) % options.length);
    } else if (event.key === 'Enter' && active >= 0) {
      event.preventDefault();
      choose(active);
    }
  });
  input.addEventListener('blur', close);

  return {
    get: () => chosen,
    set(label, value) {
      input.value = label;
      chosen = value;
      close();
    },
  };
}
