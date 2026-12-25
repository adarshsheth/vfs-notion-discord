/**
 * The Program tab: every task in a lead's programs, as a list or a board. Changes show
 * straight away and save in the background, each with an Undo. See src/program.ts.
 */

import { el } from "./dom.ts";
import { peoplePicker } from "./people.ts";
import { dateText, dotFor, gauge, programText, relativeText, sortKey, statusesFor, subtaskText, WHEN, whenOf } from "./tasks.ts";
import type { Status, StatusLists, Task, When } from "./tasks.ts";
import { doneStatus, statusIn } from "../src/statuses.ts";
import type { Person } from "../src/parse.ts";

interface ProgramTask extends Task {
  /** Whoever is responsible. id is null for someone who isn't in the Discord ID database */
  people: { id: string | null; name: string }[];
  helpers: { id: string | null; name: string }[];
  /** Other programs that see this task */
  supports: string[];
  /** Another program's task that one of theirs supports */
  viewOnly: boolean;
  sprintIds: string[];
  done: boolean;
}
interface Data {
  programs: string[];
  /** The database each one uses, its teams and subteams, and what it calls whoever is responsible */
  details: { name: string; board: string; teams: string[]; subteams: string[]; owner: string }[];
  all: boolean;
  sprint: string | null;
  sprints: { id: string; name: string; current: boolean; board: string }[];
  people: Person[];
  statuses: StatusLists;
  tasks: ProgramTask[];
  today: string;
}
interface Change {
  statusId?: string;
  deadline?: string | null;
  sprintId?: string | null;
  owner?: string | null;
  helpers?: string[];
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

const MAX_PER_REQUEST = 10;
const VIEW_KEY = "deep-view-program";
const NO_PROGRAM = "\u0000none";
const NOBODY = "\u0000nobody";

type Group = "person" | "status" | "deadline" | "program" | "team" | "subteam" | "none";
type SortKey = "deadline" | "name" | "status";

/** Remembered while the page is open */
const kept = {
  scope: "current" as "current" | "all",
  program: "all",
  team: "all",
  subteam: "all",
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

/** A task's own version of a status picked from a list that several databases share. */
const statusFor = (task: ProgramTask, statusId: string): Status | undefined =>
  statusIn(data!.statuses[task.board] ?? [], statusId, Object.values(data!.statuses));
const anyStatus = (statusId: string) => Object.values(data!.statuses).flat().find((s) => s.id === statusId)!;
const ownerWord = (task: ProgramTask) =>
  data!.details.find((d) => d.name === task.program)?.owner ?? data!.details.find((d) => d.board === task.board)?.owner ?? "Responsible";

/** What the change will look like, shown before Notion has confirmed it. */
function applyLocally(task: ProgramTask, change: Change): void {
  const { sprints, people, today } = data!;
  if (change.statusId !== undefined) {
    const status = statusFor(task, change.statusId)!;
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
  const named = (id: string) => ({ id, name: people.find((p) => p.id === id)!.name });
  if (change.helpers) task.helpers = [...task.helpers.filter((p) => p.id === null), ...change.helpers.map(named)];
  if (change.owner !== undefined) {
    task.people = change.owner === null ? [] : [named(change.owner)];
    task.helpers = task.helpers.filter((p) => p.id !== change.owner);
  }
  const { deadline, daysLeft } = task;
  task.late = !task.done && !!deadline && (daysLeft! < 0 || (deadline.hasTime && Date.parse(deadline.value) < Date.now()));
}

function describe(tasks: ProgramTask[], change: Change): string {
  const what = tasks.length === 1 ? `“${tasks[0].name}”` : plural(tasks.length, "task");
  if (change.statusId) {
    const status = anyStatus(change.statusId);
    return status.isDone && status.name.toLowerCase() === "done" ? `Marked ${what} done` : `Moved ${what} to ${status.name}`;
  }
  if (change.sprintId !== undefined) {
    const sprint = data!.sprints.find((s) => s.id === change.sprintId);
    return sprint ? `Moved ${what} to ${sprint.name}` : `Took ${what} out of its sprint`;
  }
  if (change.owner !== undefined) {
    const who = data!.people.find((p) => p.id === change.owner)?.name;
    return who ? `${who} is now responsible for ${what}` : `Nobody is responsible for ${what} now`;
  }
  if (change.helpers) return `Changed who's helping on ${what}`;
  return change.deadline === null ? `Removed the deadline from ${what}` : `Changed the deadline of ${what}`;
}

function edit(ids: string[], change: Change): void {
  let tasks = data!.tasks.filter((t) => ids.includes(t.id) && !t.viewOnly);
  const { statusId } = change;
  let skipped = "";
  if (statusId !== undefined) {
    // VFD has a Blocked status and Uplift doesn't, for example
    const unable = tasks.filter((t) => !statusFor(t, statusId));
    if (unable.length) {
      tasks = tasks.filter((t) => !unable.includes(t));
      skipped = `${unable.length === 1 ? `“${unable[0].name}”` : plural(unable.length, "task")} can't be ${anyStatus(statusId).name}: ${unable[0].program ?? "the main database"} doesn't use that status.`;
      if (!tasks.length) {
        deps.toast(skipped, "error");
        return render(); // Puts the menu back
      }
    }
  }
  if (!tasks.length) return;
  const said = [describe(tasks, change), skipped].filter(Boolean).join(". ");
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
      deps.toast(said, skipped ? "error" : "ok", action);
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

const supportsOne = (task: ProgramTask, program: string) => task.program === program || task.supports.includes(program);
/** The teams in the program shown, if it has any, like SUAS and VPP in VFD. */
const detailsShown = () => (kept.program === "all" ? data!.details : data!.details.filter((d) => d.name === kept.program));
const teamsShown = () => detailsShown().flatMap((d) => d.teams);
const subteamsShown = () => [...new Set(detailsShown().flatMap((d) => d.subteams))];
/** The statuses in the databases being looked at. */
const statusesShown = (): Status[] =>
  statusesFor(data!.statuses, [
    ...data!.details.filter((d) => kept.program === "all" || d.name === kept.program).map((d) => d.board),
    ...inScope().map((t) => t.board),
  ]);

/** Tasks in the chosen program, team and sprints. Finished ones only when asked for, or on the board. */
function inScope(): ProgramTask[] {
  return data!.tasks.filter((t) => {
    if (kept.scope === "current" && !t.current) return false;
    if (kept.team !== "all" && t.team !== kept.team) return false;
    if (kept.subteam !== "all" && !t.subteams.includes(kept.subteam)) return false;
    if (kept.program === "all") return true;
    return kept.program === NO_PROGRAM ? !t.program : supportsOne(t, kept.program);
  });
}

function matches(task: ProgramTask): boolean {
  const everyone = [...task.people, ...task.helpers];
  if (view.person === NOBODY ? task.people.length : view.person !== "all" && !everyone.some((p) => p.id === view.person)) return false;
  const search = view.search.trim().toLowerCase();
  return !search || [task.name, programText(task), task.status, task.sprint, task.partOf, ...everyone.map((p) => p.name)].join(" ").toLowerCase().includes(search);
}

function sorted(tasks: ProgramTask[]): ProgramTask[] {
  const rank = new Map(statusesFor(data!.statuses, []).map((s, i) => [s.name, i]));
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
      return by(statusesShown().map((s) => [s.name, s.name, dotFor(s)]), (t) => [t.status]);
    case "program":
      // Supported tasks can be from a program that isn't one of theirs
      return by(
        [...new Set([...data!.programs, ...tasks.flatMap((t) => t.program ?? [])])].map((p): [string, string] => [p, p]).concat([[NO_PROGRAM, "No program"]]),
        (t) => [t.program ?? NO_PROGRAM],
      );
    case "team":
      return by(
        [...new Set([...teamsShown(), ...tasks.flatMap((t) => t.team ?? [])])].map((name): [string, string] => [name, name]).concat([[NOBODY, "No team"]]),
        (t) => [t.team ?? NOBODY],
      );
    case "subteam":
      return by(
        [...new Set([...subteamsShown(), ...tasks.flatMap((t) => t.subteams)])].map((name): [string, string] => [name, name]).concat([[NOBODY, "No subteam"]]),
        (t) => (t.subteams.length ? t.subteams : [NOBODY]),
      );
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

const names = (some: { name: string }[]) => some.map((p) => p.name).join(", ");

function peopleButton(task: ProgramTask): HTMLElement {
  return el(
    "button",
    {
      class: `who-cell${task.people.length ? "" : " nobody"}`,
      title: task.helpers.length ? `Helping: ${names(task.helpers)}` : undefined,
      "aria-label": `${task.people.length ? `${ownerWord(task)}: ${names(task.people)}` : "Not assigned"}${task.helpers.length ? `, helped by ${names(task.helpers)}` : ""}. ${task.viewOnly ? "See" : "Change"}`,
      onclick: () => openPanel(task.id, "people"),
    },
    names(task.people) || (task.viewOnly ? "Not assigned" : "Assign"),
    task.helpers.length ? el("span", { class: "small" }, `+ ${task.helpers.length} helping`) : null,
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
    task.viewOnly || (data!.programs.length > 1 && kept.program === "all" && kept.group !== "program")
      ? programText(task) || "No program"
      : [kept.team === "all" && kept.group !== "team" ? task.team : "", ...(kept.subteam === "all" && kept.group !== "subteam" ? task.subteams : [])].filter(Boolean).join(", "),
    task.viewOnly ? "supported" : "",
    kept.scope === "all" ? (task.sprint ?? "No sprint") : "",
    subtaskText(task),
  ].filter(Boolean).join(", ");

function statusPill(task: ProgramTask, key: string): HTMLElement {
  const statuses = data!.statuses[task.board] ?? [];
  const current = statuses.find((s) => s.name === task.status);
  const menu = select(key, `Status of ${task.name}`, statuses.map((s) => [s.id, s.name]), current?.id ?? "", (statusId) => edit([task.id], { statusId }));
  menu.disabled = task.viewOnly;
  const pill = el("span", { class: "status" }, menu);
  pill.style.setProperty("--dot", dotFor(current));
  return pill;
}

function tickBox(label: string, tasks: ProgramTask[], key: string): HTMLElement {
  const ids = tasks.filter((t) => !t.viewOnly).map((t) => t.id);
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
    tickBox(`Tick ${task.name}`, [task], `tick-${bunch}-${task.id}`),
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

/** "RE", or every name in use when the programs shown have different ones */
const ownersShown = () => {
  const some = data!.details.filter((d) => kept.program === "all" || d.name === kept.program);
  return [...new Set((some.length ? some : data!.details).map((d) => d.owner))].join(" / ");
};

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
    tickBox("Tick every task shown", tasks, "tick-all"),
    el("span", { class: "count-label" }, plural(tasks.length, "task")),
    sortButton("name", "Task"),
    el("span", { class: "who-head" }, ownersShown()),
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
      tickBox(`Tick every task under ${bunch.title}`, bunch.tasks, `tick-group-${id}`),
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
  return sprintShown() ? "Nothing open this sprint. Try All sprints, or add some tasks." : "There's no current sprint in Notion right now. Switch to All sprints.";
}

let dragged: string | undefined;

function board(tasks: ProgramTask[]): HTMLElement {
  return el(
    "div",
    { class: "columns" },
    ...statusesShown().map((status) => {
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
            { class: `card${task.done ? " finished" : ""}${panel?.id === task.id ? " open" : ""}`, draggable: String(!task.viewOnly) },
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
  const { sprints } = data!;
  const boards = [...new Set(data!.tasks.filter((t) => view.selected.has(t.id)).map((t) => t.board))];
  const statuses = statusesFor(data!.statuses, boards);
  const done = doneStatus(statuses);
  // Each database has its own sprints, so there's only something to pick when the tasks share one
  const sprintChoices = boards.length === 1 ? sprints.filter((s) => s.board === boards[0]) : [];
  const near = kept.program === "all" ? data!.programs : [kept.program];
  const isNear = (p: Person) => p.programs.some((name) => near.includes(name));
  const people = el(
    "select",
    { "aria-label": "Make someone responsible for the ticked tasks", "data-key": "bulk-people" },
    el("option", { value: "" }, "Reassign to…"),
    ...([["In the program", data!.people.filter(isNear)], ["Everyone else", data!.people.filter((p) => !isNear(p))]] as const)
      .filter(([, some]) => some.length)
      .map(([label, some]) => el("optgroup", { label }, ...some.map((p) => el("option", { value: p.id }, p.name)))),
  );
  people.addEventListener("change", () => people.value && edit(ids, { owner: people.value }));
  return el(
    "div",
    { class: `bar wide${barShown ? "" : " enter"}`, role: "group", "aria-label": "Change ticked tasks" },
    el("span", { class: "picked" }, `${ids.length} selected`),
    el("button", { class: "clear", onclick: () => (view.selected.clear(), render()) }, "Clear"),
    people,
    el("label", { class: "bulk-date" }, "Due", dateInput("bulk-date", "Deadline for ticked tasks", "", (deadline) => edit(ids, { deadline }))),
    sprintChoices.length ? select("bulk-sprint", "Move ticked tasks to a sprint", [["", "Sprint…"], ...sprintChoices.map((s): [string, string] => [s.id, s.name])], "", (sprintId) => sprintId && edit(ids, { sprintId })) : null,
    select("bulk-status", "Move ticked tasks to a status", [["", "Status…"], ...statuses.map((s): [string, string] => [s.id, s.name])], "", (statusId) => statusId && edit(ids, { statusId })),
    el("button", { class: "done", disabled: !done, onclick: () => done && edit(ids, { statusId: done.id }) }, "Mark done"),
  );
}

/** The current sprint of the program shown: programs with their own database have their own sprints. */
function sprintShown(): string | null {
  const detail = data!.details.find((d) => d.name === kept.program);
  if (!detail) return data!.sprint;
  return data!.sprints.filter((s) => s.current && s.board === detail.board).map((s) => s.name).join(" & ") || null;
}

/** What new tasks should start with: the program shown, and its team. */
function assignTo(): string | undefined {
  const { programs, details } = data!;
  if (kept.team !== "all") return `${details.find((d) => d.teams.includes(kept.team))!.name}/${kept.team}`;
  return kept.program !== "all" && kept.program !== NO_PROGRAM ? kept.program : programs.length === 1 ? programs[0] : undefined;
}

function render(): void {
  if (!data || !isOpen) return;
  if (kept.program !== "all" && kept.program !== NO_PROGRAM && !data.programs.includes(kept.program)) kept.program = "all";
  if (kept.program === NO_PROGRAM && !data.all) kept.program = "all";
  if (kept.team !== "all" && !teamsShown().includes(kept.team)) kept.team = "all";
  if (kept.subteam !== "all" && !subteamsShown().includes(kept.subteam)) kept.subteam = "all";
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
  const people = new Map(listed.flatMap((t) => [...t.people, ...t.helpers].filter((p) => p.id).map((p): [string, string] => [p.id!, p.name])));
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
      { class: kept.program === key ? "on" : "", "aria-pressed": String(kept.program === key), "data-key": `program-${key}`, onclick: () => (keep({ program: key, team: "all", subteam: "all" }), render()) },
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
          ...data.programs.map((p) => programButton(p, p, countIn((t) => supportsOne(t, p)))),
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
        el("strong", {}, kept.scope === "all" ? "All sprints" : (sprintShown() ?? "No current sprint")),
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
      el("button", { class: "primary", onclick: () => deps.assign(assignTo()) }, "Add tasks"),
    ),
  );

  const search = el("input", { class: "search", type: "search", placeholder: "Search tasks and people", value: view.search, "aria-label": "Search tasks and people", "data-key": "search" });
  search.addEventListener("input", () => {
    view.search = search.value;
    render();
  });
  const finished = el("input", { type: "checkbox", checked: kept.finished, "data-key": "finished" });
  finished.addEventListener("change", () => (keep({ finished: finished.checked }), reload()));
  const teams = teamsShown();
  const subteams = subteamsShown();
  if ((kept.group === "team" && !teams.length) || (kept.group === "subteam" && !subteams.length)) kept.group = "person";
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
    teams.length
      ? select("team", "Show one team", [["all", "All teams"], ...teams.map((t): [string, string] => [t, t])], kept.team, (team) => (keep({ team }), render()), "filter")
      : null,
    subteams.length
      ? select("subteam", "Show one subteam", [["all", "All subteams"], ...subteams.map((t): [string, string] => [t, t])], kept.subteam, (subteam) => (keep({ subteam }), render()), "filter")
      : null,
    kept.layout === "list"
      ? select(
          "group",
          "Group tasks",
          [["person", "Group by person"], ["status", "Group by status"], ["deadline", "Group by deadline"], ...(data.programs.length > 1 ? ([["program", "Group by program"]] as [string, string][]) : []), ...(teams.length ? ([["team", "Group by team"]] as [string, string][]) : []), ...(subteams.length ? ([["subteam", "Group by subteam"]] as [string, string][]) : []), ["none", "No groups"]],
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
  const { people } = data!;
  const statuses = data!.statuses[task.board] ?? [];
  const sprints = data!.sprints.filter((s) => s.board === task.board);
  const field = (label: string, ...controls: (HTMLElement | null)[]) => el("div", { class: "field" }, el("span", { class: "field-label" }, label), ...controls);

  const status = select("", "Status", statuses.map((s) => [s.id, s.name]), statuses.find((s) => s.name === task.status)?.id ?? "", (statusId) => edit([id], { statusId }));
  const date = dateInput("", "Deadline", task.deadline?.value.slice(0, 10) ?? "", (deadline) => edit([id], { deadline }));
  const quick = (label: string, deadline: string | null) =>
    el("button", { type: "button", onclick: () => ((date.value = deadline ?? ""), edit([id], { deadline })) }, label);
  const sprint = select("", "Sprint", [...sprints.map((s): [string, string] => [s.id, s.current ? `${s.name} (current)` : s.name]), ["", "No sprint"]], sprints.find((s) => s.name === task.sprint && task.sprintIds.includes(s.id))?.id ?? "", (sprintId) => edit([id], { sprintId: sprintId || null }));
  const strangers = (some: ProgramTask["people"]) => {
    const names = some.filter((p) => p.id === null).map((p) => p.name);
    return names.length ? el("span", { class: "small" }, `Also ${names.join(", ")}, who isn't in the Discord ID database. Change that in Notion.`) : null;
  };
  const picker = (label: string, some: ProgramTask["people"], single: boolean, onChange: (ids: string[]) => void) =>
    peoplePicker({
      // Whoever is in the task's own program comes first
      people: people.map((p) => ({ ...p, mine: !!task.program && p.programs.includes(task.program) })),
      // Notion can have two accounts for one person, or someone who has since lost theirs
      ids: some.map((p) => p.id).filter((personId): personId is string => people.some((p) => p.id === personId)),
      single,
      label,
      disabled: task.viewOnly,
      mineLabel: task.program ? `In ${task.program}` : "In the program",
      othersLabel: "Everyone else",
      onChange,
    });
  const done = doneStatus(statuses);
  const notes = subtaskText(task);
  const node = el(
    "aside",
    { class: "panel", role: "dialog", "aria-label": task.name },
    el("div", { class: "panel-top" }, el("h2", {}, task.name), el("button", { class: "close", "aria-label": "Close", onclick: closePanel }, "×")),
    el("p", { class: "sub" }, [programText(task) || "No program", notes].filter(Boolean).join(", ")),
    task.viewOnly ? el("p", { class: "sub" }, `${task.program ?? "Another program"} runs this task and your program supports it, so you can see it but not change it.`) : null,
    field(ownerWord(task), picker(ownerWord(task), task.people, true, ([owner]) => edit([id], { owner: owner ?? null })), strangers(task.people)),
    field("Helping", picker("Helping", task.helpers, false, (helpers) => edit([id], { helpers })), strangers(task.helpers)),
    field("Deadline", date, el("div", { class: "quick" }, quick("Today", data!.today), quick("Tomorrow", shiftDay(data!.today, 1)), quick("In a week", shiftDay(data!.today, 7)), quick("None", null))),
    field("Status", status),
    field("Sprint", sprint),
    el(
      "div",
      { class: "panel-actions" },
      el("a", { class: "plain", href: task.url, target: "_blank", rel: "noopener", onclick: (event: MouseEvent) => deps.openLink(event, task.url) }, "Open in Notion"),
      done && !task.done && !task.viewOnly ? el("button", { class: "primary", onclick: () => (closePanel(), edit([id], { statusId: done.id })) }, "Mark done") : null,
    ),
  );
  if (task.viewOnly) node.querySelectorAll<HTMLSelectElement | HTMLInputElement>(".field select, .field input, .quick button").forEach((control) => (control.disabled = true));
  panel = { id, node };
  document.body.append(node);
  document.addEventListener("keydown", closeOnEscape, true); // Before the list of people sees it
  render(); // Marks the row this belongs to
  node.querySelector<HTMLElement>(focus === "people" ? ".people input" : ".close")?.focus({ preventScroll: true });
}
