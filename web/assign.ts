/** The Assign tab, where leads create tasks. Nothing is saved to Notion until they press Create. */

import { el } from "./dom.ts";
import { matchPeople, parseList } from "../src/parse.ts";
import type { ParsedLine, Person } from "../src/parse.ts";

interface Options {
  programs: { name: string; mine: boolean }[];
  sprints: { id: string; name: string; current: boolean }[];
  people: Person[];
  today: string;
}

/** Program, sprint and deadline are undefined until someone changes them on the row; until then they follow the top. */
interface Row {
  name: string;
  people: string[];
  /** Several people: a copy each, instead of one shared task */
  each: boolean;
  program?: string;
  sprintId?: string;
  deadline?: string;
  note?: string;
}

interface Draft {
  program: string;
  sprintId: string;
  deadline: string;
  rows: Row[];
}

interface Deps {
  root: HTMLElement;
  /** The page header with the tabs, drawn by deep.ts */
  header: () => HTMLElement;
  api: <T>(route: string, body?: unknown) => Promise<T>;
  toast: (message: string, kind?: "ok" | "error") => void;
}

const MAX_PER_REQUEST = 15;
const DRAFT_KEY = "deep-view-draft";

const emptyRow = (): Row => ({ name: "", people: [], each: false });
const isEmpty = (row: Row) => !row.name.trim() && !row.people.length;

let options: Options | undefined;
let draft: Draft | undefined;
let busy = false;
let pasting = false;
let made: { count: number; undo: string[] } | undefined;
let deps: Deps;
let bar: HTMLElement | undefined;
let sheet: HTMLElement | undefined;

export async function openAssign(given: Deps): Promise<void> {
  deps = given;
  if (!options) {
    deps.root.replaceChildren(deps.header(), el("p", { class: "empty" }, "Loading people and programs…"));
    options = await deps.api<Options>("assign");
  }
  draft ??= savedDraft() ?? freshDraft();
  tidyDraft();
  render();
}

function freshDraft(): Draft {
  const mine = options!.programs.filter((p) => p.mine);
  return {
    // With several programs, make the lead choose rather than guess
    program: mine.length === 1 ? mine[0].name : "",
    sprintId: options!.sprints.find((s) => s.current)?.id ?? "",
    deadline: "",
    rows: [],
  };
}

function savedDraft(): Draft | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "null");
    return Array.isArray(saved?.rows) ? saved : undefined;
  } catch {
    return undefined;
  }
}

/** Drop anything that has since gone from Notion, and keep one empty row at the end to type in. */
function tidyDraft(): void {
  const people = new Set(options!.people.map((p) => p.id));
  const sprints = new Set(options!.sprints.map((s) => s.id));
  const programs = new Set(options!.programs.map((p) => p.name));
  if (draft!.program && !programs.has(draft!.program)) draft!.program = "";
  if (draft!.sprintId && !sprints.has(draft!.sprintId)) draft!.sprintId = "";
  for (const row of draft!.rows) {
    row.people = row.people.filter((id) => people.has(id));
    if (row.program && !programs.has(row.program)) row.program = undefined;
    if (row.sprintId && !sprints.has(row.sprintId)) row.sprintId = undefined;
  }
  const last = draft!.rows.at(-1);
  if (!last || !isEmpty(last)) draft!.rows.push(emptyRow());
}

const save = () => sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
const filled = () => draft!.rows.filter((row) => !isEmpty(row));
const copies = (row: Row) => (row.each && row.people.length > 1 ? row.people.length : 1);

/** Something changed: remember it and update the bar, without redrawing what's being typed in. */
function changed(): void {
  save();
  drawBar();
}

// --- Menus ---------------------------------------------------------------------------

function programSelect(value: string, label: string, onChange: (value: string) => void): HTMLSelectElement {
  const option = (name: string) => el("option", { value: name, selected: name === value }, name);
  const mine = options!.programs.filter((p) => p.mine);
  const others = options!.programs.filter((p) => !p.mine);
  const select = el(
    "select",
    { "aria-label": label, disabled: busy },
    el("option", { value: "", selected: !value }, "No program"),
    ...(mine.length
      ? [
          el("optgroup", { label: "Your programs" }, ...mine.map((p) => option(p.name))),
          el("optgroup", { label: "Other programs" }, ...others.map((p) => option(p.name))),
        ]
      : others.map((p) => option(p.name))),
  );
  select.addEventListener("change", () => onChange(select.value));
  return select;
}

function sprintSelect(value: string, label: string, onChange: (value: string) => void, markCurrent = false): HTMLSelectElement {
  const select = el(
    "select",
    { "aria-label": label, disabled: busy },
    ...options!.sprints.map((s) =>
      el("option", { value: s.id, selected: s.id === value }, s.current && markCurrent ? `${s.name} (current)` : s.name),
    ),
    el("option", { value: "", selected: !value }, "No sprint"),
  );
  select.addEventListener("change", () => onChange(select.value));
  return select;
}

function dateInput(value: string, label: string, onChange: (value: string) => void): HTMLInputElement {
  const input = el("input", { type: "date", value, "aria-label": label, disabled: busy, class: value ? "" : "unset" });
  input.addEventListener("change", () => {
    input.classList.toggle("unset", !input.value);
    onChange(input.value);
  });
  return input;
}

let pickerCount = 0;

/** Type a name, choose from the list: the lead's own program first, then everyone else. */
function peoplePicker(row: Row, onCount: () => void): HTMLElement {
  const listId = `people-${pickerCount++}`;
  const input = el("input", {
    type: "text",
    role: "combobox",
    "aria-label": "Assign to",
    "aria-expanded": "false",
    "aria-controls": listId,
    "aria-autocomplete": "list",
    autocomplete: "off",
    disabled: busy,
  });
  const menu = el("div", { class: "menu", id: listId, role: "listbox", hidden: true });
  const box = el("div", { class: "people" }, input, menu);
  let shown: Person[] = [];
  let active = 0;

  const chips = () => {
    box.querySelectorAll(".chip").forEach((chip) => chip.remove());
    for (const id of row.people) {
      const name = options!.people.find((p) => p.id === id)!.name;
      const remove = el("button", { type: "button", "aria-label": `Remove ${name}`, disabled: busy, onclick: () => take(id) }, "×");
      input.before(el("span", { class: "chip" }, name, remove));
    }
    input.placeholder = row.people.length ? "" : "Add people";
  };
  const update = () => {
    chips();
    onCount();
    changed();
  };
  const take = (id: string) => {
    row.people = row.people.filter((p) => p !== id);
    update();
    input.focus();
  };
  const add = (person: Person) => {
    row.people.push(person.id);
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
    const found = matchPeople(input.value, options!.people.filter((p) => !row.people.includes(p.id)));
    const mine = found.filter((p) => p.mine);
    const others = found.filter((p) => !p.mine);
    shown = [...mine, ...others];
    active = 0;
    const group = (title: string, people: Person[], from: number) =>
      people.length
        ? el(
            "div",
            { role: "group", "aria-label": title },
            el("div", { class: "group" }, title),
            ...people.map((person, i) =>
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
    const anyMine = options!.people.some((p) => p.mine);
    const parts = [
      group("Your programs", mine, 0),
      group(anyMine ? "Other programs" : "Everyone", others, mine.length),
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
    } else if (event.key === "Backspace" && !input.value && row.people.length) {
      take(row.people.at(-1)!);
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

// --- Rows ----------------------------------------------------------------------------

function focusName(index: number): void {
  sheet?.querySelectorAll<HTMLInputElement>(".draft .task-name")[index]?.focus();
}

function addParsed(lines: ParsedLine[], at: number): void {
  const rows = lines.map((line): Row => ({
    name: line.name,
    people: line.people,
    each: false,
    program: line.program,
    deadline: line.deadline,
    note: line.notes.join(". ") || undefined,
  }));
  draft!.rows.splice(at, isEmpty(draft!.rows[at] ?? emptyRow()) ? 1 : 0, ...rows);
  tidyDraft();
  save();
  render();
}

const parse = (text: string) =>
  parseList(text, options!.people, options!.programs.map((p) => p.name), options!.today);

function drawRow(row: Row): HTMLElement {
  const index = () => draft!.rows.indexOf(row);
  const name = el("input", {
    type: "text",
    class: "task-name",
    value: row.name,
    placeholder: "Type a task…",
    "aria-label": "Task name",
    maxlength: "300",
    disabled: busy,
  });
  name.addEventListener("input", () => {
    row.name = name.value;
    clearNote();
    // Starting on the last row makes room for another
    if (row === draft!.rows.at(-1) && !isEmpty(row)) {
      draft!.rows.push(emptyRow());
      sheet!.append(drawRow(draft!.rows.at(-1)!));
    }
    changed();
  });
  name.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    focusName(index() + 1);
  });
  name.addEventListener("paste", (event) => {
    const text = event.clipboardData?.getData("text") ?? "";
    if (!/\S[^\S\n]*\r?\n\s*\S/.test(text)) return; // One line pastes as usual
    event.preventDefault();
    addParsed(parse(text), isEmpty(row) ? index() : index() + 1);
  });

  const note = el("p", { class: "note", role: "status" }, row.note);
  note.hidden = !row.note;
  const clearNote = () => {
    if (!row.note) return;
    row.note = undefined;
    note.hidden = true;
  };

  const share = el(
    "select",
    { class: "share", "aria-label": "How to share this task", disabled: busy },
    el("option", { value: "shared", selected: !row.each }, "One shared task"),
    el("option", { value: "each", selected: row.each }, "A copy each"),
  );
  share.addEventListener("change", () => {
    row.each = share.value === "each";
    changed();
  });
  const showShare = () => (share.hidden = row.people.length < 2);
  const people = peoplePicker(row, () => {
    showShare();
    clearNote();
    if (row === draft!.rows.at(-1) && !isEmpty(row)) {
      draft!.rows.push(emptyRow());
      sheet!.append(drawRow(draft!.rows.at(-1)!));
    }
  });
  showShare();

  const program = programSelect(row.program ?? draft!.program, "Program", (value) => {
    row.program = value;
    changed();
  });
  const sprint = sprintSelect(row.sprintId ?? draft!.sprintId, "Sprint", (value) => {
    row.sprintId = value;
    changed();
  });
  const deadline = dateInput(row.deadline ?? draft!.deadline, "Deadline", (value) => {
    row.deadline = value;
    changed();
  });
  const node = el(
    "div",
    { class: "draft" },
    el("div", { class: "what" }, name, note),
    el("div", { class: "who" }, people, share),
    program,
    deadline,
    sprint,
    el(
      "button",
      {
        class: "remove",
        type: "button",
        "aria-label": "Remove this task",
        disabled: busy,
        onclick: () => {
          draft!.rows.splice(index(), 1);
          tidyDraft();
          save();
          render();
        },
      },
      "×",
    ),
  );
  return node;
}

// --- The page ------------------------------------------------------------------------

function pastePanel(): HTMLElement {
  const area = el("textarea", {
    rows: 6,
    "aria-label": "Tasks to add, one per line",
    placeholder: "Order layup supplies @alex fri\nDraft sponsor email @priya @sam jan 8\nRun CFD on fuselage #VFD",
  });
  const add = el(
    "button",
    {
      class: "primary",
      type: "button",
      disabled: true,
      onclick: () => {
        const lines = parse(area.value);
        pasting = false;
        addParsed(lines, draft!.rows.length - 1);
      },
    },
    "Add to the list",
  );
  area.addEventListener("input", () => {
    const count = parse(area.value).length;
    add.disabled = !count;
    add.textContent = count ? `Add ${count} ${count === 1 ? "task" : "tasks"} to the list` : "Add to the list";
  });
  const panel = el(
    "div",
    { class: "paste" },
    el("p", {}, "One task per line. Use @ for people, # for a program, and end with a date. You can check everything before creating."),
    area,
    el(
      "div",
      { class: "paste-actions" },
      el("button", { class: "plain", type: "button", onclick: () => ((pasting = false), render()) }, "Cancel"),
      add,
    ),
  );
  queueMicrotask(() => area.focus());
  return panel;
}

function render(): void {
  const field = (label: string, control: HTMLElement) => el("label", {}, el("span", {}, label), control);
  const setDefault = (key: "program" | "sprintId" | "deadline") => (value: string) => {
    draft![key] = value;
    save();
    // Rows that haven't been changed by hand follow along
    sheet!.replaceChildren(...sheetRows());
  };
  const sheetRows = () => [
    el(
      "div",
      { class: "draft-head", "aria-hidden": "true" },
      ...["Task", "Assigned to", "Program", "Deadline", "Sprint"].map((label) => el("span", {}, label)),
    ),
    ...draft!.rows.map(drawRow),
  ];
  sheet = el("div", { class: "sheet" }, ...sheetRows());
  deps.root.replaceChildren(
    deps.header(),
    ...(made ? [madeNotice()] : []),
    el(
      "div",
      { class: "defaults" },
      field("Program", programSelect(draft!.program, "Program for every task", setDefault("program"))),
      field("Deadline", dateInput(draft!.deadline, "Deadline for every task", setDefault("deadline"))),
      field("Sprint", sprintSelect(draft!.sprintId, "Sprint for every task", setDefault("sprintId"), true)),
      el(
        "button",
        { class: "plain", type: "button", disabled: busy || pasting, onclick: () => ((pasting = true), render()) },
        "Paste a list",
      ),
    ),
    ...(pasting ? [pastePanel()] : []),
    sheet,
  );
  bar = undefined;
  drawBar();
}

function madeNotice(): HTMLElement {
  const { count, undo } = made!;
  return el(
    "div",
    { class: "made", role: "status" },
    el("span", {}, `Created ${count} ${count === 1 ? "task" : "tasks"} in Notion.`),
    undo.length ? el("button", { class: "plain", type: "button", disabled: busy, onclick: undoMade }, "Undo") : null,
  );
}

function drawBar(): void {
  const rows = filled();
  if (!rows.length) {
    bar?.remove();
    bar = undefined;
    return;
  }
  const count = rows.reduce((sum, row) => sum + copies(row), 0);
  const nobody = rows.filter((row) => !row.people.length).length;
  const next = el(
    "div",
    { class: `bar${bar ? "" : " enter"}` },
    el("span", { class: "picked" }, nobody ? `${nobody} not assigned to anyone` : "Ready to create"),
    el(
      "button",
      {
        class: "clear",
        disabled: busy,
        onclick: () => {
          draft!.rows = [];
          tidyDraft();
          save();
          render();
        },
      },
      "Clear all",
    ),
    el(
      "button",
      { class: "done", disabled: busy, onclick: create },
      busy ? "Creating…" : `Create ${count} ${count === 1 ? "task" : "tasks"}`,
    ),
  );
  if (bar) bar.replaceWith(next);
  else deps.root.append(next);
  bar = next;
}

async function create(): Promise<void> {
  if (busy) return;
  const rows = filled();
  const unnamed = rows.find((row) => !row.name.trim());
  if (unnamed) {
    deps.toast("One task has people but no name.", "error");
    focusName(draft!.rows.indexOf(unnamed));
    return;
  }
  // A copy each becomes one task per person, remembering which row it came from
  const jobs = rows.flatMap((row) =>
    (copies(row) > 1 ? row.people.map((id) => [id]) : [row.people]).map((people) => ({
      row,
      people,
      task: {
        name: row.name.trim(),
        people,
        program: row.program ?? draft!.program,
        sprintId: row.sprintId ?? draft!.sprintId,
        deadline: row.deadline ?? draft!.deadline,
      },
    })),
  );
  busy = true;
  made = undefined;
  render();
  const finished = new Set<(typeof jobs)[number]>();
  const undo: string[] = [];
  let stopped = "";
  for (const row of rows) row.note = undefined;
  for (let i = 0; i < jobs.length && !stopped; i += MAX_PER_REQUEST) {
    const batch = jobs.slice(i, i + MAX_PER_REQUEST);
    try {
      const result = await deps.api<{
        created: { index: number }[];
        problems: { index: number; error: string }[];
        undo: string | null;
      }>("create", { tasks: batch.map((job) => job.task) });
      for (const { index } of result.created) finished.add(batch[index]);
      for (const { index, error } of result.problems) batch[index].row.note = error;
      if (result.undo) undo.push(result.undo);
    } catch (error) {
      stopped = (error as Error).message;
      // The request may have got through before the connection dropped
      for (const job of batch) job.row.note = "Not confirmed. Check Notion before creating this again.";
    }
  }
  // Keep whatever didn't work, with only the people still missing their copy
  for (const row of rows) {
    const left = jobs.filter((job) => job.row === row && !finished.has(job));
    if (!left.length) draft!.rows.splice(draft!.rows.indexOf(row), 1);
    else if (copies(row) > 1) row.people = left.flatMap((job) => job.people);
  }
  if (finished.size) made = { count: finished.size, undo };
  busy = false;
  tidyDraft();
  save();
  render();
  const failed = jobs.length - finished.size;
  if (failed) deps.toast(stopped || `${failed} ${failed === 1 ? "task wasn't" : "tasks weren't"} created. They're still in the list.`, "error");
  else focusName(0);
}

async function undoMade(): Promise<void> {
  if (busy || !made) return;
  const { undo } = made;
  busy = true;
  render();
  let removed = 0;
  const left: string[] = [];
  let problem = "";
  for (const token of undo) {
    try {
      const result = await deps.api<{ removed: number; failed: number }>("undo", { undo: token });
      removed += result.removed;
      if (result.failed) problem = `${result.failed} couldn't be removed. Delete them in Notion.`;
    } catch (error) {
      left.push(token);
      problem = (error as Error).message;
    }
  }
  made = left.length ? { count: made.count - removed, undo: left } : undefined;
  busy = false;
  render();
  deps.toast(problem || `Removed ${removed} ${removed === 1 ? "task" : "tasks"}. They're in Notion's trash.`, problem ? "error" : "ok");
}
