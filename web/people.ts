/** Choosing people for a task: chips, and a list that narrows as you type. */

import { el } from "./dom.ts";
import { matchPeople } from "../src/parse.ts";
import type { Person } from "../src/parse.ts";

let pickerCount = 0;

interface Picker {
  /** Everyone to choose from. The ones marked "mine" are listed first. */
  people: Person[];
  ids: string[];
  disabled?: boolean;
  mineLabel: string;
  othersLabel: string;
  /** What this is for, read out by screen readers. Default "Assign to". */
  label?: string;
  /** Room for one person: picking someone else replaces them */
  single?: boolean;
  /** The first person is responsible, and marked with this, like "RE". Pressing another name puts them first. */
  lead?: string;
  onChange: (ids: string[]) => void;
}

/** Type a name, choose from the list: the closest people first, then everyone else. */
export function peoplePicker({ people, disabled, mineLabel, othersLabel, label = "Assign to", single, lead, onChange, ...given }: Picker): HTMLElement {
  let ids = [...given.ids];
  const listId = `people-${pickerCount++}`;
  const input = el("input", {
    type: "text",
    role: "combobox",
    "aria-label": label,
    "aria-expanded": "false",
    "aria-controls": listId,
    "aria-autocomplete": "list",
    autocomplete: "off",
    disabled,
  });
  const menu = el("div", { class: "menu", id: listId, role: "listbox", hidden: true });
  const box = el("div", { class: "people" }, input, menu);
  let shown: Person[] = [];
  let active = 0;

  const chips = () => {
    box.querySelectorAll(".chip").forEach((chip) => chip.remove());
    for (const [i, id] of ids.entries()) {
      const name = people.find((p) => p.id === id)!.name;
      const first = lead && i === 0;
      const shown =
        !lead || first
          ? name
          : el(
              "button",
              { type: "button", class: "swap", disabled, title: `Make ${name} the ${lead}`, "aria-label": `${name} is helping. Make them the ${lead}`, onclick: () => ((ids = [id, ...ids.filter((p) => p !== id)]), update()) },
              name,
            );
      const remove = el("button", { type: "button", "aria-label": `Remove ${name}`, disabled, onclick: () => take(id) }, "×");
      input.before(el("span", { class: `chip${first ? " lead" : ""}` }, first ? el("b", {}, lead) : null, shown, remove));
    }
    input.placeholder = ids.length ? "" : single ? "Pick one person" : "Add people";
  };
  const update = () => {
    chips();
    onChange([...ids]);
  };
  const take = (id: string) => {
    ids = ids.filter((p) => p !== id);
    update();
    input.focus();
  };
  const add = (person: Person) => {
    ids = single ? [person.id] : [...ids, person.id];
    input.value = "";
    update();
    close(); // It would cover the rows below. Typing or clicking opens it again.
  };
  const close = () => {
    menu.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };
  const highlight = () => {
    menu.querySelectorAll<HTMLElement>("[role=option]").forEach((node, i) => {
      node.setAttribute("aria-selected", String(i === active));
      if (i !== active) return;
      input.setAttribute("aria-activedescendant", node.id);
      // Scroll the menu only, never the page
      if (node.offsetTop < menu.scrollTop + 28) menu.scrollTop = node.offsetTop - 28;
      else if (node.offsetTop + node.offsetHeight > menu.scrollTop + menu.clientHeight) {
        menu.scrollTop = node.offsetTop + node.offsetHeight - menu.clientHeight;
      }
    });
  };
  const open = () => {
    const found = matchPeople(input.value, people.filter((p) => !ids.includes(p.id)));
    const mine = found.filter((p) => p.mine);
    const others = found.filter((p) => !p.mine);
    shown = [...mine, ...others];
    active = 0;
    const group = (title: string, some: Person[], from: number) =>
      some.length
        ? el(
            "div",
            { role: "group", "aria-label": title },
            el("div", { class: "group" }, title),
            ...some.map((person, i) =>
              el(
                "div",
                {
                  role: "option",
                  id: `${listId}-${from + i}`,
                  // Before the input loses focus and the menu closes
                  onmousedown: (event: MouseEvent) => {
                    event.preventDefault();
                    add(person);
                  },
                },
                el("span", {}, person.name),
                person.programs.length ? el("span", { class: "of" }, person.programs.join(", ")) : null,
              ),
            ),
          )
        : null;
    const anyMine = people.some((p) => p.mine);
    const parts = [
      group(mineLabel, mine, 0),
      group(anyMine ? othersLabel : "Everyone", others, mine.length),
    ].filter((part): part is HTMLDivElement => !!part);
    menu.replaceChildren(...(parts.length ? parts : [el("div", { class: "group" }, "No one matches that name")]));
    menu.hidden = false;
    menu.scrollTop = 0;
    input.setAttribute("aria-expanded", "true");
    highlight();
  };

  input.addEventListener("focus", open);
  input.addEventListener("click", open);
  input.addEventListener("input", open);
  input.addEventListener("blur", close);
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (menu.hidden) return open();
      if (shown.length) active = (active + (event.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length;
      highlight();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (!menu.hidden && shown[active]) add(shown[active]);
    } else if (event.key === "Tab" && input.value.trim() && shown[active]) {
      add(shown[active]);
      close();
    } else if (event.key === "Escape") {
      close();
    } else if (event.key === "Backspace" && !input.value && ids.length) {
      take(ids.at(-1)!);
    }
  });
  box.addEventListener("mousedown", (event) => {
    if (event.target !== box) return;
    event.preventDefault();
    input.focus();
  });
  chips();
  return box;
}
