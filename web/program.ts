/**
 * The Program tab: every task in a lead's programs, as a list or a board. Changes show
 * straight away and save in the background, each with an Undo. See src/program.ts.
 */

import { el } from "./dom.ts";
import { peoplePicker } from "./people.ts";
import { dateText, dotFor, gauge, relativeText, sortKey, WHEN, whenOf } from "./tasks.ts";
import type { Status, Task, When } from "./tasks.ts";
import type { Person } from "../src/parse.ts";

interface ProgramTask extends Task {
  /** id is null for someone who isn't in the Discord ID database */
  people: { id: string | null; name: string }[];
  sprintIds: string[];
  done: boolean;
}
interface Data {
  programs: string[];
  all: boolean;
  sprint: string | null;
  sprints: { id: string; name: string; current: boolean }[];
  people: Person[];
  statuses: Status[];
  doneStatusId: string | null;
  tasks: ProgramTask[];
  today: string;
}
interface Change {
  statusId?: string;
  deadline?: string | null;
  sprintId?: string | null;
  people?: string[];
}
interface Deps {
  root: HTMLElement;
  tabs: () => HTMLElement | null;
  api: <T>(route: string, body?: unknown) => Promise<T>;
  toast: (message: string, kind?: "ok" | "error", action?: { label: string; run: () => void }) => void;
  openLink: (event: MouseEvent, url: string) => void;
  /** Go to the Assign tab, with this program chosen */
  assign: (program?: string) => void;
}

const MAX_PER_REQUEST = 15;
const VIEW_KEY = "deep-view-program";
const NO_PROGRAM = "\u0000none";
const NOBODY = "\u0000nobody";

type Group = "person" | "status" | "deadline" | "program" | "none";
type SortKey = "deadline" | "name" | "status";

/** Remembered while the page is open */
const kept = {
  scope: "current" as "current" | "all",
  program: "all",
  layout: "list" as "list" | "board",
  group: "person" as Group,
  finished: false,
};
try {
  Object.assign(kept, JSON.parse(sessionStorage.getItem(VIEW_KEY) ?? "{}"));
} catch {
  // Start with the usual view
}
const view = {
  when: "all" as When,
  person: "all",
  search: "",
  sort: "deadline" as SortKey,
  ascending: true,
  selected: new Set<string>(),
  collapsed: new Set<string>(),
};

let deps: Deps;
let data: Data | undefined;
let isOpen = false;
let loading = false;
let barShown = false;
/** Saves run one after another, so quick changes to one task land in order */
let saving: Promise<void> = Promise.resolve();
let unsaved = 0;
let panel: { id: string; node: HTMLElement } | undefined;

export async function openProgram(given: Deps): Promise<void> {
  deps = given;
  isOpen = true;
  if (data) render();
  else deps.root.replaceChildren(el("div", {}, deps.tabs(), el("p", { class: "empty" }, "Loading your program's tasks…")));
  await load();
}

export function closeProgram(): void {
  isOpen = false;
  barShown = false;
  closePanel();
}

let loads = 0;
async function load(): Promise<void> {
  const mine = ++loads;
  loading = true;
  if (data && isOpen) render();
  try {
    await saving; // Otherwise the answer could be from before the last change
    const fresh = await deps.api<Data>(`program?scope=${kept.scope}${kept.finished ? "&finished=1" : ""}`);
    if (mine !== loads) return; // They've asked for something else since
    if (unsaved) return load(); // Something changed meanwhile, so this is already out of date
    data = fresh;
  } finally {
    if (mine === loads) loading = false;
  }
  if (!isOpen) return;
  if (panel && !data.tasks.some((t) => t.id === panel!.id)) closePanel();
  render();
}

const reload = () => load().catch((error) => {
  if (isOpen && data) render();
  deps.toast((error as Error).message, "error");
});

function keep(change: Partial<typeof kept>): void {
  Object.assign(kept, change);
  sessionStorage.setItem(VIEW_KEY, JSON.stringify(kept));
}

// --- Changing tasks ---------------------------------------------------------------------

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);
}

/** What the change will look like, shown before Notion has confirmed it. */
function applyLocally(task: ProgramTask, change: Change): void {
  const { statuses, sprints, people, today } = data!;
  if (change.statusId !== undefined) {
    const status = statuses.find((s) => s.id === change.statusId)!;
    task.status = status.name;
    task.done = status.isDone;
  }
  if (change.deadline !== undefined) {
    task.deadline = change.deadline === null ? null : { value: change.deadline, hasTime: false };
    task.daysLeft = change.deadline === null ? null : Math.round((Date.parse(change.deadline) - Date.parse(today)) / 864e5);
  }
  if (change.sprintId !== undefined) {
    const sprint = sprints.find((s) => s.id === change.sprintId);
    task.sprintIds = sprint ? [sprint.id] : [];
    task.sprint = sprint?.name ?? null;
    task.current = !!sprint?.current;
  }
  if (change.people) {
    const picked = change.people.map((id) => ({ id, name: people.find((p) => p.id === id)!.name }));
    task.people = [...task.people.filter((p) => p.id === null), ...picked];
  }
  const { deadline, daysLeft } = task;
  task.late = !task.done && !!deadline && (daysLeft! < 0 || (deadline.hasTime && Date.parse(deadline.value) < Date.now()));
}

function describe(tasks: ProgramTask[], change: Change): string {
  const what = tasks.length === 1 ? `“${tasks[0].name}”` : plural(tasks.length, "task");
  if (change.statusId) {
    const status = data!.statuses.find((s) => s.id === change.statusId)!;
    return change.statusId === data!.doneStatusId ? `Marked ${what} done` : `Moved ${what} to ${status.name}`;
  }
  if (change.sprintId !== undefined) {
    const sprint = data!.sprints.find((s) => s.id === change.sprintId);
    return sprint ? `Moved ${what} to ${sprint.name}` : `Took ${what} out of its sprint`;
  }
  if (change.people) return `Changed who's on ${what}`;
  return change.deadline === null ? `Removed the deadline from ${what}` : `Changed the deadline of ${what}`;
}

function edit(ids: string[], change: Change): void {
  const tasks = data!.tasks.filter((t) => ids.includes(t.id));
  if (!tasks.length) return;
  const said = describe(tasks, change);
  for (const task of tasks) applyLocally(task, change);
  unsaved++;
  render();
  saving = saving.then(async () => {
    const undo: string[] = [];
    const problems: string[] = [];
    try {
      for (let i = 0; i < tasks.length; i += MAX_PER_REQUEST) {
        const result = await deps.api<{ problems: string[]; undo: string | null }>("edit", {
          taskIds: tasks.slice(i, i + MAX_PER_REQUEST).map((t) => t.id),
          change,
        });
        problems.push(...result.problems);
        if (result.undo) undo.push(result.undo);
      }
    } catch (error) {
      problems.push((error as Error).message);
    }
    unsaved--;
    const action = undo.length ? { label: "Undo", run: () => undoEdit(undo) } : undefined;
    if (problems.length) {
      deps.toast(undo.length ? `Some tasks weren't changed: ${problems[0]}` : problems[0], "error", action);
      reload(); // Show what Notion really has
    } else {
      deps.toast(said, "ok", action);
      if (isOpen) render();
    }
  });
}

function undoEdit(tokens: string[]): void {
  unsaved++;
  if (isOpen) render();
  saving = saving.then(async () => {
    let failed = 0;
    let problem = "";
    for (const undo of tokens) {
      try {
        failed += (await deps.api<{ failed: number }>("restore", { undo })).failed;
      } catch (error) {
        problem = (error as Error).message;
      }
    }
    unsaved--;
    if (failed) problem ||= `${plural(failed, "task")} couldn't be put back. Change them by hand.`;
    deps.toast(problem || "Put back the way it was", problem ? "error" : "ok");
    closePanel();
    reload();
  });
}

// --- What to show -------------------------------------------------------------------------

/** Tasks in the chosen program and sprints. Finished ones only when asked for, or on the board. */
function inScope(): ProgramTask[] {
  return data!.tasks.filter((t) => {
    if (kept.scope === "current" && !t.current) return false;
    if (kept.program === "all") return true;
    return kept.program === NO_PROGRAM ? !t.program : t.program === kept.program;
  });
}

function matches(task: ProgramTask): boolean {
  if (view.person === NOBODY ? task.people.length : view.person !== "all" && !task.people.some((p) => p.id === view.person)) return false;
  const search = view.search.trim().toLowerCase();
  return !search || [task.name, task.program, task.status, task.sprint, ...task.people.map((p) => p.name)].join(" ").toLowerCase().includes(search);
}

function sorted(tasks: ProgramTask[]): ProgramTask[] {
  const rank = new Map(data!.statuses.map((s, i) => [s.name, i]));
  return tasks.sort((a, b) => {
    const by =
      view.sort === "name" ? 0
      : view.sort === "status" ? (rank.get(a.status) ?? 99) - (rank.get(b.status) ?? 99)
      // Both without a deadline would be Infinity - Infinity
      : sortKey(a) === sortKey(b) ? 0 : sortKey(a) - sortKey(b);
    return (by || a.name.localeCompare(b.name)) * (view.ascending ? 1 : -1);
  });
}

interface Bunch {
  key: string;
  title: string;
  tasks: ProgramTask[];
  color?: string;
}

function bunches(tasks: ProgramTask[]): Bunch[] {
  const by = (list: [string, string, string?][], keysOf: (t: ProgramTask) => string[]): Bunch[] =>
    list
      .map(([key, title, color]) => ({ key, title, color, tasks: tasks.filter((t) => keysOf(t).includes(key)) }))
      .filter((b) => b.tasks.length);
  switch (kept.group) {
    case "none":
      return [{ key: "all", title: "", tasks }];
    case "status":
      return by(data!.statuses.map((s) => [s.name, s.name, dotFor(s)]), (t) => [t.status]);
    case "program":
      return by([...data!.programs.map((p): [string, string] => [p, p]), [NO_PROGRAM, "No program"]], (t) => [t.program ?? NO_PROGRAM]);
    case "deadline":
      return by([...WHEN, ["done", "Finished"]], (t) => [t.done ? "done" : whenOf(t)]);
    case "person": {
      const key = (p: { id: string | null; name: string }) => p.id ?? p.name;
      const names = new Map(tasks.flatMap((t) => t.people.map((p): [string, string] => [key(p), p.name])));
      const late = (b: Bunch) => b.tasks.filter((t) => t.late).length;
      const people = by([...names], (t) => t.people.map(key));
      // Whoever most needs a hand comes first
      people.sort((a, b) => late(b) - late(a) || b.tasks.length - a.tasks.length || a.title.localeCompare(b.title));
      return [...by([[NOBODY, "Not assigned"]], (t) => (t.people.length ? [] : [NOBODY])), ...people];
    }
  }
}

/** People in the programs shown who have no open tasks there. */
function freePeople(tasks: ProgramTask[]): Person[] {
  if (kept.group !== "person" || view.person !== "all" || view.when !== "all" || view.search.trim()) return [];
  const programs = kept.program === "all" ? data!.programs : [kept.program];
  const busy = new Set(tasks.filter((t) => !t.done).flatMap((t) => t.people.map((p) => p.id)));
  return data!.people.filter((p) => !busy.has(p.id) && p.programs.some((name) => programs.includes(name)));
}

// --- Drawing --------------------------------------------------------------------------------

/** data-key marks a control, so it keeps the keyboard focus when the page is redrawn */
function select(key: string, label: string, options: [value: string, label: string][], value: string, onChange: (value: string) => void, className = ""): HTMLSelectElement {
  const node = el(
    "select",
    { "data-key": key, "aria-label": label, class: className },
    ...options.map(([v, text]) => el("option", { value: v, selected: v === value }, text)),
  );
  node.addEventListener("change", () => onChange(node.value));
  return node;
}

function toggles(label: string, options: [string, string][], value: string, onPick: (value: string) => void): HTMLElement {
  return el(
    "div",
    { class: "scope", role: "group", "aria-label": label },
    ...options.map(([key, text]) =>
      el("button", { class: key === value ? "on" : "", "aria-pressed": String(key === value), "data-key": `${label}-${key}`, onclick: () => key !== value && onPick(key) }, text),
    ),
  );
}

const personNames = (task: ProgramTask) =>
  task.people.length > 2 ? `${task.people[0].name} + ${task.people.length - 1} more` : task.people.map((p) => p.name).join(", ");

function peopleButton(task: ProgramTask): HTMLElement {
  return el(
    "button",
    {
      class: `who-cell${task.people.length ? "" : " nobody"}`,
      title: task.people.length > 2 ? task.people.map((p) => p.name).join(", ") : undefined,
      "aria-label": `${task.people.length ? `Assigned to ${task.people.map((p) => p.name).join(", ")}` : "Not assigned"}. Change`,
      onclick: () => openPanel(task.id, "people"),
    },
    personNames(task) || "Assign",
  );
}

function due(task: ProgramTask): HTMLElement {
  if (task.done) return el("span", { class: "due none" }, el("span", { class: "when" }, dateText(task)));
  const tone = task.late ? " late" : !task.deadline ? " none" : task.daysLeft !== null && task.daysLeft <= 2 ? " soon" : "";
  const relative = relativeText(task);
  return el("span", { class: `due${tone}` }, el("span", { class: "when" }, dateText(task)), relative ? el("span", { class: "rel" }, relative) : null);
}

/** What the headings don't already say: the program when several show, the sprint when all do. */
const small = (task: ProgramTask) =>
  [
    data!.programs.length > 1 && kept.program === "all" && kept.group !== "program" ? (task.program ?? "No program") : "",
    kept.scope === "all" ? (task.sprint ?? "No sprint") : "",
  ].filter(Boolean).join(", ");

function statusPill(task: ProgramTask, key: string): HTMLElement {
  const { statuses } = data!;
  const current = statuses.find((s) => s.name === task.status);
  const pill = el(
    "span",
    { class: "status" },
    select(key, `Status of ${task.name}`, statuses.map((s) => [s.id, s.name]), current?.id ?? "", (statusId) => edit([task.id], { statusId })),
  );
  pill.style.setProperty("--dot", dotFor(current));
  return pill;
}

function tickBox(label: string, ids: string[], key: string): HTMLElement {
  const box = el("input", { type: "checkbox", "aria-label": label, "data-key": key, checked: ids.length > 0 && ids.every((id) => view.selected.has(id)), disabled: !ids.length });
  box.addEventListener("change", () => {
    for (const id of ids) box.checked ? view.selected.add(id) : view.selected.delete(id);
    render();
  });
  return el("span", { class: "tick" }, box);
}

function row(task: ProgramTask, bunch: string): HTMLElement {
  const note = small(task);
  return el(
    "div",
    { class: `row task${view.selected.has(task.id) ? " ticked" : ""}${task.done ? " finished" : ""}${panel?.id === task.id ? " open" : ""}` },
    tickBox(`Tick ${task.name}`, [task.id], `tick-${bunch}-${task.id}`),
    el(
      "div",
      { class: "name" },
      el("button", { class: "open-task", "data-key": `open-${bunch}-${task.id}`, onclick: () => openPanel(task.id) }, task.name),
      note ? el("span", { class: "small" }, note) : null,
    ),
    el("div", { class: "meta" }, peopleButton(task), due(task)),
    statusPill(task, `status-${bunch}-${task.id}`),
  );
}

/** How much someone has on, next to everyone else: longer is more, in the gauge's colours. */
function workload(tasks: ProgramTask[], most: number): HTMLElement {
  const open = tasks.filter((t) => !t.done);
  const bar = el("span", { class: "load", "aria-hidden": "true" });
  bar.style.width = `${(open.length / most) * 100}%`;
  for (const [key, , color] of WHEN) {
    const count = open.filter((t) => whenOf(t) === key).length;
    if (!count) continue;
    const part = el("i");
    part.style.flexGrow = String(count);
    part.style.background = color;
    bar.append(part);
  }
  return el("span", { class: "load-track" }, bar);
}

function list(tasks: ProgramTask[]): HTMLElement {
  const groups = bunches(sorted(tasks));
  const most = Math.max(1, ...groups.map((b) => b.tasks.filter((t) => !t.done).length));
  const sortButton = (key: SortKey, label: string) =>
    el(
      "button",
      {
        class: `sort${view.sort === key ? " on" : ""}`,
        "data-key": `sort-${key}`,
        "aria-label": `Sort by ${label.toLowerCase()}`,
        onclick: () => {
          view.ascending = view.sort === key ? !view.ascending : true;
          view.sort = key;
          render();
        },
      },
      label,
      view.sort === key ? (view.ascending ? " ↑" : " ↓") : "",
    );
  const head = el(
    "div",
    { class: "row head" },
    tickBox("Tick every task shown", tasks.map((t) => t.id), "tick-all"),
    el("span", { class: "count-label" }, plural(tasks.length, "task")),
    sortButton("name", "Task"),
    el("span", { class: "who-head" }, "Assigned to"),
    sortButton("deadline", "Deadline"),
    sortButton("status", "Status"),
    select("sort", "Sort tasks", [["deadline", "By deadline"], ["name", "By name"], ["status", "By status"]], view.sort, (value) => {
      view.sort = value as SortKey;
      view.ascending = true;
      render();
    }, "sort-select"),
  );
  const parts = groups.flatMap((bunch) => {
    if (kept.group === "none") return bunch.tasks.map((t) => row(t, bunch.key));
    const id = `${kept.group}-${bunch.key}`;
    const shut = view.collapsed.has(id);
    const late = bunch.tasks.filter((t) => t.late).length;
    const swatch = bunch.color ? el("i", { class: "swatch" }) : null;
    if (swatch) swatch.style.background = bunch.color!;
    const header = el(
      "div",
      { class: "bunch" },
      tickBox(`Tick every task under ${bunch.title}`, bunch.tasks.map((t) => t.id), `tick-group-${id}`),
      el(
        "button",
        {
          class: `fold${shut ? " shut" : ""}`,
          "data-key": `fold-${id}`,
          "aria-expanded": String(!shut),
          onclick: () => {
            shut ? view.collapsed.delete(id) : view.collapsed.add(id);
            render();
          },
        },
        swatch,
        el("span", { class: "title" }, bunch.title),
        el("span", { class: "n" }, plural(bunch.tasks.length, "task")),
        late ? el("span", { class: "late-count" }, `${late} late`) : null,
      ),
      kept.group === "person" ? workload(bunch.tasks, most) : null,
    );
    return [header, ...(shut ? [] : bunch.tasks.map((t) => row(t, bunch.key)))];
  });
  return el("div", { class: "list program-list" }, head, ...(parts.length ? parts : [el("p", { class: "empty" }, nothingText())]));
}

function nothingText(): string {
  if (view.when !== "all" || view.person !== "all" || view.search.trim()) return "No tasks match. Try another filter.";
  if (kept.scope === "all") return "Nothing open in any sprint.";
  return data!.sprint ? "Nothing open this sprint. Try All sprints, or add some tasks." : "There's no current sprint in Notion right now. Switch to All sprints.";
}

let dragged: string | undefined;

function board(tasks: ProgramTask[]): HTMLElement {
  return el(
    "div",
    { class: "columns" },
    ...data!.statuses.map((status) => {
      const inside = tasks.filter((t) => t.status === status.name);
      const swatch = el("i", { class: "swatch" });
      swatch.style.background = dotFor(status);
      const hint = status.isDone && !kept.finished ? "Drop a task here to finish it" : "Drop a task here";
      const column = el(
        "section",
        { class: "column", "aria-label": status.name },
        el("h2", {}, swatch, status.name, el("span", { class: "n" }, status.isDone && !kept.finished && !inside.length ? "" : String(inside.length))),
        ...inside.map((task) => {
          const note = small(task);
          const card = el(
            "article",
            { class: `card${task.done ? " finished" : ""}${panel?.id === task.id ? " open" : ""}`, draggable: "true" },
            el("button", { class: "open-task", "data-key": `open-board-${task.id}`, onclick: () => openPanel(task.id) }, task.name),
            note ? el("span", { class: "small" }, note) : null,
            el("div", { class: "meta" }, peopleButton(task), due(task)),
          );
          card.addEventListener("dragstart", (event) => {
            dragged = task.id;
            event.dataTransfer!.effectAllowed = "move";
            event.dataTransfer!.setData("text/plain", task.name);
            card.classList.add("dragging");
          });
          card.addEventListener("dragend", () => {
            dragged = undefined;
            card.classList.remove("dragging");
          });
          return card;
        }),
        inside.length ? null : el("p", { class: "drop-hint" }, hint),
      );
      column.addEventListener("dragover", (event) => {
        if (!dragged) return;
        event.preventDefault();
        column.classList.add("over");
      });
      column.addEventListener("dragleave", (event) => {
        if (!column.contains(event.relatedTarget as Node | null)) column.classList.remove("over");
      });
      column.addEventListener("drop", (event) => {
        event.preventDefault();
        column.classList.remove("over");
        const id = dragged;
        if (id && data!.tasks.find((t) => t.id === id)?.status !== status.name) edit([id], { statusId: status.id });
      });
      return column;
    }),
  );
}

/** A date from the picker. While a year is being typed, the browser reports years like 0002. */
function dateInput(key: string, label: string, value: string, onPick: (value: string) => void): HTMLInputElement {
  const input = el("input", { type: "date", value, "aria-label": label, "data-key": key });
  input.addEventListener("change", () => input.value >= "2000" && onPick(input.value));
  return input;
}

function actionBar(): HTMLElement | null {
  const ids = [...view.selected];
  if (!ids.length) return null;
  const { statuses, sprints, doneStatusId } = data!;
  const near = kept.program === "all" ? data!.programs : [kept.program];
  const isNear = (p: Person) => p.programs.some((name) => near.includes(name));
  const people = el(
    "select",
    { "aria-label": "Reassign ticked tasks to", "data-key": "bulk-people" },
    el("option", { value: "" }, "Reassign to…"),
    ...([["In the program", data!.people.filter(isNear)], ["Everyone else", data!.people.filter((p) => !isNear(p))]] as const)
      .filter(([, some]) => some.length)
      .map(([label, some]) => el("optgroup", { label }, ...some.map((p) => el("option", { value: p.id }, p.name)))),
  );
  people.addEventListener("change", () => people.value && edit(ids, { people: [people.value] }));
  return el(
    "div",
    { class: `bar wide${barShown ? "" : " enter"}`, role: "group", "aria-label": "Change ticked tasks" },
    el("span", { class: "picked" }, `${ids.length} selected`),
    el("button", { class: "clear", onclick: () => (view.selected.clear(), render()) }, "Clear"),
    people,
    el("label", { class: "bulk-date" }, "Due", dateInput("bulk-date", "Deadline for ticked tasks", "", (deadline) => edit(ids, { deadline }))),
    select("bulk-sprint", "Move ticked tasks to a sprint", [["", "Sprint…"], ...sprints.map((s): [string, string] => [s.id, s.name])], "", (sprintId) => sprintId && edit(ids, { sprintId })),
    select("bulk-status", "Move ticked tasks to a status", [["", "Status…"], ...statuses.map((s): [string, string] => [s.id, s.name])], "", (statusId) => statusId && edit(ids, { statusId })),
    el("button", { class: "done", disabled: !doneStatusId, onclick: () => doneStatusId && edit(ids, { statusId: doneStatusId }) }, "Mark done"),
  );
}

function render(): void {
  if (!data || !isOpen) return;
  if (kept.program !== "all" && kept.program !== NO_PROGRAM && !data.programs.includes(kept.program)) kept.program = "all";
  if (kept.program === NO_PROGRAM && !data.all) kept.program = "all";
  if (!data.programs.length) {
    deps.root.replaceChildren(
      el("div", {}, deps.tabs(), el("h1", {}, "Program tasks")),
      el("p", { class: "empty" }, "The bot can't tell which program you lead. It goes by your Discord roles, and none of yours match a program in Notion. Ask an officer to add the right role."),
    );
    return;
  }

  const inView = inScope();
  const open = inView.filter((t) => !t.done);
  const listed = inView.filter((t) => !t.done || kept.finished || kept.layout === "board");
  // The person menu lists whoever has tasks here, so it never leads to an empty page
  const people = new Map(listed.flatMap((t) => t.people.filter((p) => p.id).map((p): [string, string] => [p.id!, p.name])));
  if (view.person !== "all" && view.person !== NOBODY && !people.has(view.person)) view.person = "all";
  const found = listed.filter(matches);
  const shown = found.filter((t) => view.when === "all" || (!t.done && whenOf(t) === view.when));
  const visible = new Set(shown.map((t) => t.id));
  for (const id of view.selected) if (!visible.has(id) || kept.layout === "board") view.selected.delete(id);

  const late = open.filter((t) => t.late).length;
  const nobody = open.filter((t) => !t.people.length).length;
  const countIn = (test: (t: ProgramTask) => boolean) => data!.tasks.filter((t) => !t.done && (kept.scope === "all" || t.current) && test(t)).length;
  const programButton = (key: string, label: string, count: number) =>
    el(
      "button",
      { class: kept.program === key ? "on" : "", "aria-pressed": String(kept.program === key), "data-key": `program-${key}`, onclick: () => (keep({ program: key }), render()) },
      label,
      el("span", { class: "n" }, String(count)),
    );
  const unfiled = data.all ? countIn((t) => !t.program) : 0;
  const switcher =
    data.programs.length > 1 || unfiled
      ? el(
          "div",
          { class: "programs switcher", role: "group", "aria-label": "Program" },
          programButton("all", data.all ? "All programs" : "All my programs", countIn(() => true)),
          ...data.programs.map((p) => programButton(p, p, countIn((t) => t.program === p))),
          unfiled || kept.program === NO_PROGRAM ? programButton(NO_PROGRAM, "No program", unfiled) : null,
        )
      : null;
  const title = kept.program === NO_PROGRAM ? "No program" : kept.program !== "all" ? kept.program : data.programs.length === 1 ? data.programs[0] : data.all ? "All programs" : "My programs";

  const top = el(
    "div",
    { class: "top" },
    el(
      "div",
      {},
      deps.tabs(),
      el("h1", {}, title),
      el(
        "p",
        { class: "sub" },
        el("strong", {}, kept.scope === "all" ? "All sprints" : (data.sprint ?? "No current sprint")),
        `, ${plural(open.length, "open task")}`,
        late ? el("span", { class: "late-count" }, `, ${late} late`) : "",
        nobody ? `, ${nobody} not assigned` : "",
      ),
    ),
    el(
      "div",
      { class: "actions" },
      toggles("Which sprints", [["current", "This sprint"], ["all", "All sprints"]], kept.scope, (scope) => (keep({ scope: scope as typeof kept.scope }), reload())),
      el("button", { class: "refresh", "data-key": "refresh", disabled: loading || unsaved > 0, onclick: reload }, unsaved ? "Saving…" : loading ? "Loading…" : "Refresh"),
      el("button", { class: "primary", onclick: () => deps.assign(kept.program !== "all" && kept.program !== NO_PROGRAM ? kept.program : data!.programs.length === 1 ? data!.programs[0] : undefined) }, "Add tasks"),
    ),
  );

  const search = el("input", { class: "search", type: "search", placeholder: "Search tasks and people", value: view.search, "aria-label": "Search tasks and people", "data-key": "search" });
  search.addEventListener("input", () => {
    view.search = search.value;
    render();
  });
  const finished = el("input", { type: "checkbox", checked: kept.finished, "data-key": "finished" });
  finished.addEventListener("change", () => (keep({ finished: finished.checked }), reload()));
  const tools = el(
    "div",
    { class: "tools program-tools" },
    search,
    select(
      "person",
      "Show one person",
      [["all", "Everyone"], [NOBODY, "Not assigned"], ...[...people].sort((a, b) => a[1].localeCompare(b[1]))],
      view.person,
      (person) => ((view.person = person), render()),
      "filter",
    ),
    kept.layout === "list"
      ? select(
          "group",
          "Group tasks",
          [["person", "Group by person"], ["status", "Group by status"], ["deadline", "Group by deadline"], ...(data.programs.length > 1 ? ([["program", "Group by program"]] as [string, string][]) : []), ["none", "No groups"]],
          kept.group,
          (group) => (keep({ group: group as Group }), render()),
          "filter",
        )
      : null,
    el("label", { class: "check", title: kept.scope === "all" ? "Finished in the last 30 days" : undefined }, finished, "Show finished"),
    toggles("Layout", [["list", "List"], ["board", "Board"]], kept.layout, (layout) => (keep({ layout: layout as typeof kept.layout }), render())),
  );

  const free = kept.layout === "list" ? freePeople(inView) : [];
  const bar = kept.layout === "list" ? actionBar() : null;
  const active = document.activeElement as HTMLElement | null;
  const focused = deps.root.contains(active) ? active?.dataset.key : undefined;
  const sideways = deps.root.querySelector(".columns")?.scrollLeft ?? 0;
  const parts = [
    top,
    switcher,
    ...(open.length ? gauge(found.filter((t) => !t.done), view.when, (when) => ((view.when = when), render())) : []),
    tools,
    kept.layout === "board" ? board(sorted(shown)) : list(shown),
    free.length
      ? el("details", { class: "free" }, el("summary", {}, `${plural(free.length, "person", "people")} with nothing open`), el("p", {}, free.map((p) => p.name).join(", ")))
      : null,
    bar,
  ];
  barShown = !!bar;
  deps.root.replaceChildren(...parts.filter((part): part is HTMLElement => !!part));
  if (sideways) deps.root.querySelector(".columns")!.scrollLeft = sideways;
  if (focused) {
    const again = [...deps.root.querySelectorAll<HTMLElement>("[data-key]")].find((node) => node.dataset.key === focused);
    again?.focus({ preventScroll: true });
    if (again instanceof HTMLInputElement && again.type === "search") again.setSelectionRange(again.value.length, again.value.length);
  }
}

// --- One task's details ------------------------------------------------------------------------

function closePanel(): void {
  if (!panel) return;
  const { id, node } = panel;
  const hadFocus = node.contains(document.activeElement);
  node.remove();
  panel = undefined;
  document.removeEventListener("keydown", closeOnEscape, true);
  if (!isOpen) return;
  render();
  if (hadFocus) [...deps.root.querySelectorAll<HTMLElement>("[data-key]")].find((n) => n.dataset.key!.startsWith("open-") && n.dataset.key!.endsWith(id))?.focus({ preventScroll: true });
}

function closeOnEscape(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  // The first Escape closes the list of people, if it's showing
  if (panel?.node.querySelector(".menu:not([hidden])")) return;
  closePanel();
}

function openPanel(id: string, focus?: "people"): void {
  const task = data!.tasks.find((t) => t.id === id);
  if (!task) return;
  panel?.node.remove();
  document.removeEventListener("keydown", closeOnEscape, true);
  const { statuses, sprints, people } = data!;
  const field = (label: string, ...controls: (HTMLElement | null)[]) => el("div", { class: "field" }, el("span", { class: "field-label" }, label), ...controls);

  const status = select("", "Status", statuses.map((s) => [s.id, s.name]), statuses.find((s) => s.name === task.status)?.id ?? "", (statusId) => edit([id], { statusId }));
  const date = dateInput("", "Deadline", task.deadline?.value.slice(0, 10) ?? "", (deadline) => edit([id], { deadline }));
  const quick = (label: string, deadline: string | null) =>
    el("button", { type: "button", onclick: () => ((date.value = deadline ?? ""), edit([id], { deadline })) }, label);
  const sprint = select("", "Sprint", [...sprints.map((s): [string, string] => [s.id, s.current ? `${s.name} (current)` : s.name]), ["", "No sprint"]], sprints.find((s) => s.name === task.sprint && task.sprintIds.includes(s.id))?.id ?? "", (sprintId) => edit([id], { sprintId: sprintId || null }));
  const strangers = task.people.filter((p) => p.id === null).map((p) => p.name);
  const picker = peoplePicker({
    // Whoever is in the task's own program comes first
    people: people.map((p) => ({ ...p, mine: !!task.program && p.programs.includes(task.program) })),
    // Notion can have two accounts for one person, or someone who has since lost theirs
    ids: task.people.map((p) => p.id).filter((personId): personId is string => people.some((p) => p.id === personId)),
    mineLabel: task.program ? `In ${task.program}` : "In the program",
    othersLabel: "Everyone else",
    onChange: (ids) => edit([id], { people: ids }),
  });
  const done = statuses.find((s) => s.id === data!.doneStatusId);
  const node = el(
    "aside",
    { class: "panel", role: "dialog", "aria-label": task.name },
    el("div", { class: "panel-top" }, el("h2", {}, task.name), el("button", { class: "close", "aria-label": "Close", onclick: closePanel }, "×")),
    el("p", { class: "sub" }, task.program ?? "No program"),
    field("Assigned to", picker, strangers.length ? el("span", { class: "small" }, `Also ${strangers.join(", ")}, who isn't in the Discord ID database. Change that in Notion.`) : null),
    field("Deadline", date, el("div", { class: "quick" }, quick("Today", data!.today), quick("Tomorrow", shiftDay(data!.today, 1)), quick("In a week", shiftDay(data!.today, 7)), quick("None", null))),
    field("Status", status),
    field("Sprint", sprint),
    el(
      "div",
      { class: "panel-actions" },
      el("a", { class: "plain", href: task.url, target: "_blank", rel: "noopener", onclick: (event: MouseEvent) => deps.openLink(event, task.url) }, "Open in Notion"),
      done && !task.done ? el("button", { class: "primary", onclick: () => (closePanel(), edit([id], { statusId: done.id })) }, "Mark done") : null,
    ),
  );
  panel = { id, node };
  document.body.append(node);
  document.addEventListener("keydown", closeOnEscape, true); // Before the list of people sees it
  render(); // Marks the row this belongs to
  node.querySelector<HTMLElement>(focus === "people" ? ".people input" : ".close")?.focus({ preventScroll: true });
}
