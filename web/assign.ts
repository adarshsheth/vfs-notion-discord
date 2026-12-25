/** The Assign tab, where leads create tasks. Nothing is saved to Notion until they press Create. */

import { el } from "./dom.ts";
import { peoplePicker } from "./people.ts";
import { parseList, programWith } from "../src/parse.ts";
import type { ParsedLine, Person } from "../src/parse.ts";

interface Options {
  /** board says which database a program's tasks are in, and owner what it calls whoever is responsible */
  programs: { name: string; mine: boolean; board: string; teams: string[]; subteams: string[]; owner: string }[];
  sprints: { id: string; name: string; current: boolean; board: string }[];
  people: Person[];
  today: string;
}

/** Program, subteam, sprint and deadline are undefined until someone changes them on the row; until then they follow the top. */
interface Row {
  name: string;
  /** The first is responsible for it, and the rest help */
  people: string[];
  /** Several people: a copy each, instead of one shared task */
  each: boolean;
  program?: string;
  subteam?: string;
  sprintId?: string;
  deadline?: string;
  note?: string;
}

interface Draft {
  program: string;
  subteam: string;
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

/** The main database: programs without their own, and tasks with no program */
const MAIN = "main";

let options: Options | undefined;
let draft: Draft | undefined;
let busy = false;
let pasting = false;
let made: { count: number; undo: string[] } | undefined;
let deps: Deps;
let bar: HTMLElement | undefined;
let sheet: HTMLElement | undefined;

/** With a program, new tasks start in it, unless there's already a list half written. */
export async function openAssign(given: Deps, program?: string): Promise<void> {
  deps = given;
  if (!options) {
    deps.root.replaceChildren(deps.header(), el("p", { class: "empty" }, "Loading people and programs…"));
    options = await deps.api<Options>("assign");
  }
  draft ??= savedDraft() ?? freshDraft();
  if (program && !filled().length) setProgram(program);
  tidyDraft();
  render();
}

/** A choice is a program, or a team in one as "VFD/SUAS" */
const infoOf = (choice: string) => options!.programs.find((p) => p.name === choice.split("/")[0]);
const boardOf = (choice: string) => infoOf(choice)?.board ?? MAIN;
const currentSprint = (choice: string) => options!.sprints.find((s) => s.current && s.board === boardOf(choice))?.id ?? "";
const choices = () => options!.programs.flatMap((p) => [p.name, ...p.teams.map((team) => `${p.name}/${team}`)]);

const subteamsOf = (choice: string) => infoOf(choice)?.subteams ?? [];

/** The program every task starts with. Another database has other sprints, so start with its current one. */
function setProgram(program: string): void {
  if (boardOf(program) !== boardOf(draft!.program)) draft!.sprintId = currentSprint(program);
  if (!subteamsOf(program).includes(draft!.subteam)) draft!.subteam = "";
  draft!.program = program;
}

const programOf = (row: Row) => row.program ?? draft!.program;
/** A row follows the sprint at the top, unless its program has sprints of its own. */
const sprintOf = (row: Row) =>
  row.sprintId ?? (boardOf(programOf(row)) === boardOf(draft!.program) ? draft!.sprintId : currentSprint(programOf(row)));

/** And it follows the subteam at the top, if it's in the same program. */
const subteamOf = (row: Row) => row.subteam ?? (infoOf(programOf(row)) === infoOf(draft!.program) ? draft!.subteam : "");

function freshDraft(): Draft {
  const mine = options!.programs.filter((p) => p.mine);
  // With several programs, make the lead choose rather than guess
  const program = mine.length === 1 ? mine[0].name : "";
  return {
    program,
    subteam: "",
    sprintId: currentSprint(program),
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
  const programs = new Set(choices());
  const fits = (sprintId: string, program: string) => options!.sprints.some((s) => s.id === sprintId && s.board === boardOf(program));
  if (draft!.program && !programs.has(draft!.program)) draft!.program = "";
  if (!subteamsOf(draft!.program).includes(draft!.subteam)) draft!.subteam = "";
  if (draft!.sprintId && !fits(draft!.sprintId, draft!.program)) draft!.sprintId = currentSprint(draft!.program);
  for (const row of draft!.rows) {
    row.people = row.people.filter((id) => people.has(id));
    if (row.program && !programs.has(row.program)) row.program = undefined;
    if (row.subteam && !subteamsOf(programOf(row)).includes(row.subteam)) row.subteam = undefined;
    if (row.sprintId && !fits(row.sprintId, programOf(row))) row.sprintId = undefined;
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
  const option = (choice: string) => el("option", { value: choice, selected: choice === value }, choice.replace("/", ": "));
  const all = (some: Options["programs"]) => some.flatMap((p) => [p.name, ...p.teams.map((team) => `${p.name}/${team}`)]).map(option);
  const mine = options!.programs.filter((p) => p.mine);
  const others = options!.programs.filter((p) => !p.mine);
  const select = el(
    "select",
    { "aria-label": label, disabled: busy },
    el("option", { value: "", selected: !value }, "No program"),
    ...(mine.length
      ? [
          el("optgroup", { label: "Your programs" }, ...all(mine)),
          el("optgroup", { label: "Other programs" }, ...all(others)),
        ]
      : all(others)),
  );
  select.addEventListener("change", () => onChange(select.value));
  return select;
}

/** Nothing for a program without subteams. */
function subteamSelect(value: string, program: string, label: string, onChange: (value: string) => void): HTMLSelectElement | null {
  const names = subteamsOf(program);
  if (!names.length) return null;
  const select = el(
    "select",
    { "aria-label": label, disabled: busy, class: value ? "" : "unset" },
    el("option", { value: "", selected: !value }, "No subteam"),
    ...names.map((name) => el("option", { value: name, selected: name === value }, name)),
  );
  select.addEventListener("change", () => {
    select.classList.toggle("unset", !select.value);
    onChange(select.value);
  });
  return select;
}

function sprintSelect(value: string, program: string, label: string, onChange: (value: string) => void, markCurrent = false): HTMLSelectElement {
  const select = el(
    "select",
    { "aria-label": label, disabled: busy },
    ...options!.sprints.filter((s) => s.board === boardOf(program)).map((s) =>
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

// --- Rows ----------------------------------------------------------------------------

function focusName(index: number): void {
  sheet?.querySelectorAll<HTMLInputElement>(".draft .task-name")[index]?.focus();
}

function addParsed(lines: ParsedLine[], at: number): void {
  const rows = lines.map((line): Row => ({
    name: line.name,
    people: line.people,
    each: false,
    // #sensorfusion is enough to know which program it's for
    program: line.program ?? (programWith(line.subteam, draft!.program, options!.programs) === draft!.program ? undefined : programWith(line.subteam, draft!.program, options!.programs)),
    subteam: line.subteam,
    deadline: line.deadline,
    note: line.notes.join(". ") || undefined,
  }));
  draft!.rows.splice(at, isEmpty(draft!.rows[at] ?? emptyRow()) ? 1 : 0, ...rows);
  tidyDraft();
  save();
  render();
}

const parse = (text: string) =>
  parseList(text, options!.people, choices(), options!.today, options!.programs.flatMap((p) => p.subteams));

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

  const ownerLabel = () => infoOf(programOf(row))?.owner ?? options!.programs.find((p) => p.board === MAIN)?.owner ?? "RE";
  const share = el(
    "select",
    { class: "share", "aria-label": "How to share this task", disabled: busy },
    el("option", { value: "shared", selected: !row.each }, `${ownerLabel()} is first, the rest help`),
    el("option", { value: "each", selected: row.each }, "A copy each"),
  );
  share.addEventListener("change", () => {
    row.each = share.value === "each";
    changed();
  });
  const showShare = () => (share.hidden = row.people.length < 2);
  const people = peoplePicker({
    people: options!.people,
    ids: row.people,
    disabled: busy,
    lead: ownerLabel(),
    label: `${ownerLabel()} first, then anyone helping`,
    mineLabel: "Your programs",
    othersLabel: "Other programs",
    onChange: (ids) => {
      row.people = ids;
      showShare();
      clearNote();
      if (row === draft!.rows.at(-1) && !isEmpty(row)) {
        draft!.rows.push(emptyRow());
        sheet!.append(drawRow(draft!.rows.at(-1)!));
      }
      changed();
    },
  });
  showShare();

  const program = programSelect(programOf(row), "Program", (value) => {
    if (boardOf(value) !== boardOf(programOf(row))) row.sprintId = undefined;
    if (row.subteam && !subteamsOf(value).includes(row.subteam)) row.subteam = undefined;
    row.program = value;
    changed();
    // Another program can have other sprints and subteams
    const next = drawRow(row);
    node.replaceWith(next);
    next.querySelector<HTMLElement>("select[aria-label=Program]")?.focus();
  });
  const subteam = subteamSelect(subteamOf(row), programOf(row), "Subteam", (value) => {
    row.subteam = value;
    changed();
  });
  const sprint = sprintSelect(sprintOf(row), programOf(row), "Sprint", (value) => {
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
    el("div", { class: "where" }, program, subteam),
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
    el("p", {}, "One task per line. Use @ for people, whoever is responsible first. Use # for a program, team or subteam, and end with a date. You can check everything before creating."),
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
  const setDefault = (key: "program" | "subteam" | "sprintId" | "deadline") => (value: string) => {
    if (key === "program") {
      setProgram(value);
      tidyDraft();
      save();
      // Another program can have other sprints and subteams
      render();
      deps.root.querySelector<HTMLElement>(".defaults select")?.focus();
      return;
    } else draft![key] = value;
    save();
    // Rows that haven't been changed by hand follow along
    sheet!.replaceChildren(...sheetRows());
  };
  const sheetRows = () => [
    el(
      "div",
      { class: "draft-head", "aria-hidden": "true" },
      ...["Task", "Who", "Program", "Deadline", "Sprint"].map((label) => el("span", {}, label)),
    ),
    ...draft!.rows.map(drawRow),
  ];
  sheet = el("div", { class: "sheet" }, ...sheetRows());
  const subteam = subteamSelect(draft!.subteam, draft!.program, "Subteam for every task", setDefault("subteam"));
  deps.root.replaceChildren(
    deps.header(),
    ...(made ? [madeNotice()] : []),
    el(
      "div",
      { class: "defaults" },
      field("Program", programSelect(draft!.program, "Program for every task", setDefault("program"))),
      subteam ? field("Subteam", subteam) : null,
      field("Deadline", dateInput(draft!.deadline, "Deadline for every task", setDefault("deadline"))),
      field("Sprint", sprintSelect(draft!.sprintId, draft!.program, "Sprint for every task", setDefault("sprintId"), true)),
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
        program: programOf(row),
        subteam: subteamOf(row),
        sprintId: sprintOf(row),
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
