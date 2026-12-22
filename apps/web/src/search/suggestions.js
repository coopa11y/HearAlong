/** One editable combobox controller for both the static Wiki and the app. */
export function connectSuggestions(input, list, onChoose) {
  const listeners = new globalThis.AbortController();
  const { signal } = listeners;
  let items = [];
  let active = -1;
  let dismissed = false;
  let composing = false;

  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", list.id);

  function highlight(index) {
    list.children[active]?.setAttribute("aria-selected", "false");
    active = index;
    const option = list.children[index];
    if (!option) {
      input.removeAttribute("aria-activedescendant");
      return;
    }
    option.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", option.id);
    // Scroll the popup, not the page or the search field.
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }

  function reflect() {
    const open = items.length > 0 && !dismissed && !composing && input.ownerDocument.activeElement === input;
    list.hidden = !open;
    input.setAttribute("aria-expanded", String(open));
    if (!open) highlight(-1);
  }

  function replaceOptions(next) {
    if (
      next.length === items.length &&
      next.every(
        ({ value, label, detail }, i) =>
          value === items[i].value && label === items[i].label && detail === items[i].detail,
      )
    )
      return;
    highlight(-1);
    items = next;
    const doc = list.ownerDocument;
    list.replaceChildren(
      ...items.map(({ label, detail }, index) => {
        const option = doc.createElement("li");
        option.id = `${list.id}-${index}`;
        option.dataset.index = String(index);
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");
        option.textContent = label;
        if (detail) {
          const context = doc.createElement("small");
          context.textContent = detail;
          option.append(context);
        }
        return option;
      }),
    );
    list.scrollTop = 0;
    reflect();
  }

  function dismiss() {
    dismissed = true;
    reflect();
  }

  function choose(index) {
    const item = items[index];
    if (!item || list.hidden) return;
    dismiss();
    onChoose(item.value);
  }

  input.addEventListener(
    "focus",
    () => {
      dismissed = false;
      reflect();
    },
    { signal },
  );
  input.addEventListener("blur", dismiss, { signal });
  input.addEventListener(
    "compositionstart",
    () => {
      composing = true;
      replaceOptions([]);
    },
    { signal },
  );
  input.addEventListener(
    "compositionend",
    () => {
      composing = false;
    },
    { signal },
  );
  input.addEventListener(
    "input",
    () => {
      dismissed = false;
      replaceOptions([]);
    },
    { signal },
  );
  input.addEventListener(
    "keydown",
    event => {
      if (composing || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (items.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        dismissed = false;
        reflect();
        highlight(
          event.key === "ArrowDown"
            ? Math.min(active + 1, items.length - 1)
            : active < 0
              ? items.length - 1
              : Math.max(active - 1, 0),
        );
      } else if (event.key === "Escape" && !list.hidden) {
        event.preventDefault();
        dismiss();
      } else if (event.key === "Enter" && active >= 0 && !list.hidden) {
        event.preventDefault();
        choose(active);
      }
    },
    { signal },
  );
  list.addEventListener("mousedown", event => event.preventDefault(), { signal });
  list.addEventListener(
    "click",
    event => {
      const option = event.target.closest("[role=option]");
      if (option) choose(Number(option.dataset.index));
    },
    { signal },
  );
  reflect();
  return {
    replaceOptions,
    dismiss,
    dispose() {
      listeners.abort();
      replaceOptions([]);
      for (const name of ["role", "aria-autocomplete", "aria-controls", "aria-expanded", "aria-activedescendant"])
        input.removeAttribute(name);
    },
  };
}
