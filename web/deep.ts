/**
 * Deep View: the full task board. The same page runs two ways:
 *   - in the browser, from a private link (#t=…) the Deep View button makes
 *   - inside Discord as an Activity, signing in with Discord's one-click authorize prompt
 * It talks to the Worker's API at api/… (see src/deep.ts).
 */

import { DiscordSDK } from "@discord/embedded-app-sdk";
import { openAssign } from "./assign.ts";
import { el } from "./dom.ts";

interface Status {
  id: string;
  name: string;
  isDone: boolean;
  color?: string;
}
interface Task {
  id: string;
  name: string;
  url: string;
  program: string | null;
  status: string;
  deadline: { value: string; hasTime: boolean } | null;
  late: boolean;
  daysLeft: number | null;
  sprint: string | null;
  current: boolean;
}
interface Board {
  member: { name: string };
  scope: Scope;
  sprint: string | null;
  statuses: Status[];
  doneStatusId: string | null;
  tasks: Task[] | null;
  /** Leads also get the Assign tab */
  isLead: boolean;
}

const MAX_PER_REQUEST = 15;
const LINK_KEY = "deep-view-link";
const params = new URLSearchParams(location.search);
// Discord adds these when it opens the page as an Activity
const inDiscord = params.has("frame_id") && params.has("instance_id");
document.documentElement.classList.toggle("in-discord", inDiscord);

let auth = "";
let sdk: DiscordSDK | undefined;
let board: Board | null = null;
type Scope = "current" | "all";
const SCOPE_KEY = "deep-view-scope";

const view = {
  tab: "mine" as "mine" | "assign",
  scope: (sessionStorage.getItem(SCOPE_KEY) === "all" ? "all" : "current") as Scope,
  when: "all" as "all" | "late" | "week" | "later" | "none",
  program: "all",
  search: "",
  sort: "deadline" as "deadline" | "name" | "program" | "status",
  ascending: true,
  selected: new Set<string>(),
  busy: false,
};

class ApiError extends Error {
  signIn = false;
}

async function api<T = any>(route: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (auth) headers.Authorization = auth;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(`api/${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Couldn't reach the bot. Check your connection and try again.");
  }
  const data = await response.json().catch(() => ({ error: "The bot sent back something unexpected. Try again." }));
  if (!response.ok) {
    const error = new ApiError(data.error ?? "Something went wrong. Try again.");
    error.signIn = !!data.signIn;
    throw error;
  }
  return data;
}

async function signIn(): Promise<void> {
  if (!inDiscord) {
    const fromLink = new URLSearchParams(location.hash.slice(1)).get("t");
    if (fromLink) {
      sessionStorage.setItem(LINK_KEY, fromLink);
      // Keep the link out of the address bar, screenshots and screen shares
      history.replaceState(null, "", location.pathname);
    }
    const token = fromLink ?? sessionStorage.getItem(LINK_KEY);
    if (!token) throw new ApiError("Open Deep View from the button on the task dashboard in Discord.");
    auth = `Link ${token}`;
    return;
  }
  const { clientId } = await api<{ clientId: string }>("config");
  sdk = new DiscordSDK(clientId);
  await sdk.ready();
  const { code } = await sdk.commands.authorize({
    client_id: clientId,
    response_type: "code",
    state: "",
    prompt: "none",
    scope: ["identify"],
  });
  const { access_token } = await api<{ access_token: string }>("token", { code });
  await sdk.commands.authenticate({ access_token });
  auth = `Bearer ${access_token}`;
}

const app = document.getElementById("app")!;
const toastArea = document.getElementById("toast")!;
let toastTimer = 0;

function toast(message: string, kind: "ok" | "error" = "ok"): void {
  toastArea.textContent = message;
  toastArea.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastArea.className = "toast"), 6000);
}

function message(title: string, body: string, action?: HTMLElement): void {
  app.replaceChildren(el("div", { class: "message" }, el("h1", {}, title), el("p", {}, body), action));
}

// --- Dates ---------------------------------------------------------------------------

function dateText(task: Task): string {
  if (!task.deadline) return "No deadline";
  const { value, hasTime } = task.deadline;
  return hasTime
    ? new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : new Date(`${value.slice(0, 10)}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

function relativeText(task: Task): string {
  const d = task.daysLeft;
  if (d === null) return "";
  if (task.late) return d < 0 ? `${-d} ${d === -1 ? "day" : "days"} late` : "Late today";
  if (d === 0) return "Today";
  if (d === 1) return "Tomorrow";
  return d <= 7 ? `In ${d} days` : "";
}

type When = "all" | "late" | "week" | "later" | "none";
function whenOf(task: Task): Exclude<When, "all"> {
  if (!task.deadline) return "none";
  if (task.late) return "late";
  return task.daysLeft !== null && task.daysLeft <= 7 ? "week" : "later";
}
const WHEN: [Exclude<When, "all">, string, string][] = [
  ["late", "Late", "var(--late)"],
  ["week", "This week", "var(--soon)"],
  ["later", "Later", "var(--later)"],
  ["none", "No deadline", "var(--none)"],
];

function sortKey(task: Task): number {
  if (!task.deadline) return Infinity;
  const { value, hasTime } = task.deadline;
  return Date.parse(hasTime ? value : `${value.slice(0, 10)}T23:59:59Z`);
}

/** Notion's status colours, as dots. */
const DOTS: Record<string, string> = {
  default: "#9a9ba3", gray: "#9a9ba3", brown: "#b08d74", orange: "#e59a5b", yellow: "#d9b44a",
  green: "#5bbf8a", blue: "#6aa6f0", purple: "#a98bf0", pink: "#e58ab8", red: "#f2766b",
};
function dotFor(status: Status | undefined): string {
  if (status?.color && DOTS[status.color]) return DOTS[status.color];
  if (status?.isDone) return DOTS.green;
  return /progress|doing|review/i.test(status?.name ?? "") ? DOTS.blue : DOTS.gray;
}

// --- Filtering and sorting ----------------------------------------------------------

type SortKey = "deadline" | "name" | "program" | "status";

function shownTasks(tasks: Task[]): Task[] {
  const search = view.search.trim().toLowerCase();
  const picked = tasks.filter((t) => {
    if (search && !`${t.name} ${t.program ?? ""} ${t.status} ${t.sprint ?? ""}`.toLowerCase().includes(search)) return false;
    if (view.when !== "all" && whenOf(t) !== view.when) return false;
    return view.program === "all" || t.program === view.program;
  });
  const text = (t: Task) =>
    view.sort === "name" ? t.name : view.sort === "program" ? (t.program ?? "￿") : t.status;
  picked.sort((a, b) => {
    const order =
      view.sort === "deadline" ? sortKey(a) - sortKey(b) || a.name.localeCompare(b.name) : text(a).localeCompare(text(b));
    return view.ascending ? order : -order;
  });
  return picked;
}

// --- Changing tasks -----------------------------------------------------------------

async function setStatus(taskIds: string[], statusId: string): Promise<void> {
  if (!board || view.busy || !taskIds.length) return;
  const status = board.statuses.find((s) => s.id === statusId);
  view.busy = true;
  render();
  let changed = 0;
  const problems: string[] = [];
  try {
    for (let i = 0; i < taskIds.length; i += MAX_PER_REQUEST) {
      const result = await api<{ changed: string[]; problems: string[] }>("set", {
        taskIds: taskIds.slice(i, i + MAX_PER_REQUEST),
        statusId,
      });
      changed += result.changed.length;
      problems.push(...result.problems);
    }
    const tasks = changed === 1 ? "1 task" : `${changed} tasks`;
    const done = status?.isDone ? `Marked ${tasks} done` : `Moved ${tasks} to ${status?.name ?? "the new status"}`;
    toast(problems.length ? `${done}. ${problems.length} couldn't be changed: ${problems[0]}` : done, problems.length ? "error" : "ok");
  } catch (error) {
    toast((error as Error).message, "error");
  }
  view.selected.clear();
  view.busy = false;
  await load(false);
}

// --- Drawing ------------------------------------------------------------------------

function openLink(event: MouseEvent, url: string): void {
  if (!sdk) return; // In the browser the link opens normally, in a new tab
  event.preventDefault();
  sdk.commands.openExternalLink({ url }).catch(() => toast("Discord wouldn't open that link.", "error"));
}

function statusPill(task: Task, statuses: Status[]): HTMLElement {
  const current = statuses.find((s) => s.name === task.status);
  const select = el(
    "select",
    { "aria-label": `Status of ${task.name}`, disabled: view.busy },
    ...statuses.map((s) => el("option", { value: s.id, selected: s === current }, s.name)),
  );
  select.addEventListener("change", () => setStatus([task.id], select.value));
  const pill = el("span", { class: "status" }, select);
  pill.style.setProperty("--dot", dotFor(current));
  return pill;
}

function sortButton(key: SortKey, label: string): HTMLElement {
  const active = view.sort === key;
  return el(
    "button",
    {
      class: `sort${active ? " on" : ""}`,
      "aria-label": `Sort by ${label.toLowerCase()}`,
      onclick: () => {
        view.ascending = active ? !view.ascending : true;
        view.sort = key;
        render();
      },
    },
    label,
    active ? (view.ascending ? " ↑" : " ↓") : "",
  );
}

function gauge(tasks: Task[]): HTMLElement[] {
  const counts = Object.fromEntries(WHEN.map(([key]) => [key, tasks.filter((t) => whenOf(t) === key).length]));
  const bar = el(
    "div",
    { class: `gauge${view.when !== "all" ? " focused" : ""}`, "aria-hidden": "true" },
    ...WHEN.filter(([key]) => counts[key]).map(([key, , color]) => {
      const part = el("span", { class: view.when === key ? "on" : "" });
      part.style.flexGrow = String(counts[key]);
      part.style.background = color;
      return part;
    }),
  );
  const pick = (key: When) => () => {
    view.when = view.when === key ? "all" : key;
    render();
  };
  const legend = el(
    "ul",
    { class: "legend", "aria-label": "Filter by deadline" },
    el(
      "li",
      {},
      el(
        "button",
        { class: view.when === "all" ? "on" : "", "aria-pressed": String(view.when === "all"), onclick: pick("all") },
        el("span", { class: "label" }, "All"),
        el("span", { class: "n" }, String(tasks.length)),
      ),
    ),
    ...WHEN.filter(([key]) => counts[key]).map(([key, label, color]) => {
      const swatch = el("i");
      swatch.style.background = color;
      return el(
        "li",
        {},
        el(
          "button",
          { class: view.when === key ? "on" : "", "aria-pressed": String(view.when === key), onclick: pick(key) },
          swatch,
          el("span", { class: "label" }, label),
          el("span", { class: "n" }, String(counts[key])),
        ),
      );
    }),
  );
  return [bar, legend];
}

async function switchScope(scope: Scope): Promise<void> {
  if (!board || board.scope === scope) return;
  view.scope = scope;
  sessionStorage.setItem(SCOPE_KEY, scope);
  view.selected.clear();
  view.busy = true;
  render();
  await load(false);
  view.busy = false;
  render();
}

/** So the action bar only slides in when it first appears, not on every tick */
let barShown = false;

/** "My tasks" and "Assign", for leads only. Everyone else has just the one view. */
function tabs(): HTMLElement | null {
  if (!board?.isLead) return null;
  const tab = (key: typeof view.tab, label: string) =>
    el("button", { class: view.tab === key ? "on" : "", "aria-current": view.tab === key ? "page" : undefined, onclick: () => switchTab(key) }, label);
  return el("nav", { class: "tabs", "aria-label": "Views" }, tab("mine", "My tasks"), tab("assign", "Assign"));
}

function assignHeader(): HTMLElement {
  return el(
    "div",
    {},
    tabs(),
    el("h1", {}, "Assign tasks"),
    el("p", { class: "sub" }, "Nothing is saved to Notion until you press Create."),
  );
}

async function switchTab(tab: typeof view.tab): Promise<void> {
  if (view.tab === tab || view.busy) return;
  view.tab = tab;
  barShown = false;
  if (tab === "mine") {
    render();
    await load(false); // Pick up anything they just assigned themselves
    return;
  }
  try {
    await openAssign({ root: app, header: assignHeader, api, toast });
  } catch (error) {
    view.tab = "mine";
    render();
    toast((error as Error).message, "error");
  }
}

function render(): void {
  if (!board || view.tab !== "mine") return;
  const { member, sprint, statuses, doneStatusId, tasks, scope } = board;
  const late = tasks?.filter((t) => t.late).length ?? 0;
  const scopeButton = (value: Scope, label: string) =>
    el(
      "button",
      { "aria-pressed": String(scope === value), class: scope === value ? "on" : "", disabled: view.busy, onclick: () => switchScope(value) },
      label,
    );
  const top = el(
    "div",
    { class: "top" },
    el(
      "div",
      {},
      tabs(),
      el("h1", {}, member.name),
      el(
        "p",
        { class: "sub" },
        el("strong", {}, scope === "all" ? "All sprints" : (sprint ?? "No current sprint")),
        tasks ? `, ${tasks.length} open ${tasks.length === 1 ? "task" : "tasks"}` : "",
        late ? el("span", { class: "late-count" }, `, ${late} late`) : "",
      ),
    ),
    el(
      "div",
      { class: "actions" },
      el(
        "div",
        { class: "scope", role: "group", "aria-label": "Which sprints" },
        scopeButton("current", sprint ? "This sprint" : "Current sprint"),
        scopeButton("all", "All sprints"),
      ),
      el("button", { class: "refresh", onclick: () => load(false), disabled: view.busy }, view.busy ? "Saving…" : "Refresh"),
    ),
  );
  if (tasks === null || !tasks.length) {
    const text =
      tasks === null
        ? "There's no current sprint in Notion right now. Switch to All sprints to see everything assigned to you."
        : scope === "all"
          ? "Nothing open in any sprint."
          : "Nothing open this sprint. Switch to All sprints to see tasks from other sprints.";
    app.replaceChildren(top, el("p", { class: "empty" }, text));
    return;
  }

  for (const id of view.selected) if (!tasks.some((t) => t.id === id)) view.selected.delete(id);
  const programs = [...new Set(tasks.map((t) => t.program).filter((p): p is string => !!p))].sort();
  if (view.program !== "all" && !programs.includes(view.program)) view.program = "all";
  const shown = shownTasks(tasks);

  const search = el("input", {
    class: "search",
    type: "search",
    placeholder: "Search tasks",
    value: view.search,
    "aria-label": "Search tasks",
  });
  search.addEventListener("input", () => {
    view.search = search.value;
    render();
    const again = app.querySelector<HTMLInputElement>(".search")!;
    again.focus();
    again.setSelectionRange(again.value.length, again.value.length);
  });
  const programButton = (key: string, label: string) =>
    el(
      "button",
      {
        class: view.program === key ? "on" : "",
        "aria-pressed": String(view.program === key),
        onclick: () => {
          view.program = key;
          render();
        },
      },
      label,
    );
  const tools = el(
    "div",
    { class: "tools" },
    search,
    programs.length > 1
      ? el(
          "div",
          { class: "programs", role: "group", "aria-label": "Filter by program" },
          programButton("all", "All programs"),
          ...programs.map((p) => programButton(p, p)),
        )
      : null,
  );

  const allTicked = shown.length > 0 && shown.every((t) => view.selected.has(t.id));
  const tickAll = el("input", {
    type: "checkbox",
    "aria-label": "Tick every task shown",
    checked: allTicked,
    disabled: view.busy || !shown.length,
  });
  tickAll.addEventListener("change", () => {
    for (const t of shown) tickAll.checked ? view.selected.add(t.id) : view.selected.delete(t.id);
    render();
  });
  const sortSelect = el(
    "select",
    { class: "sort-select", "aria-label": "Sort tasks" },
    ...(
      [["deadline", "By deadline"], ["name", "By name"], ["program", "By program"], ["status", "By status"]] as const
    ).map(([value, label]) => el("option", { value, selected: view.sort === value }, label)),
  );
  sortSelect.addEventListener("change", () => {
    view.sort = sortSelect.value as SortKey;
    view.ascending = true;
    render();
  });
  const head = el(
    "div",
    { class: "row head" },
    el("span", { class: "tick" }, tickAll),
    el("span", { class: "count-label" }, `${shown.length} ${shown.length === 1 ? "task" : "tasks"}`),
    sortButton("name", "Task"),
    sortButton("program", "Program"),
    sortButton("deadline", "Deadline"),
    sortButton("status", "Status"),
    sortSelect,
  );

  const rows = shown.map((task) => {
    const tick = el("input", {
      type: "checkbox",
      "aria-label": `Tick ${task.name}`,
      checked: view.selected.has(task.id),
      disabled: view.busy,
    });
    tick.addEventListener("change", () => {
      tick.checked ? view.selected.add(task.id) : view.selected.delete(task.id);
      render();
    });
    const tone = task.late ? " late" : !task.deadline ? " none" : task.daysLeft !== null && task.daysLeft <= 2 ? " soon" : "";
    return el(
      "div",
      { class: `row task${view.selected.has(task.id) ? " ticked" : ""}` },
      el("span", { class: "tick" }, tick),
      el(
        "div",
        { class: "name" },
        el("a", { href: task.url, target: "_blank", rel: "noopener", onclick: (e: MouseEvent) => openLink(e, task.url) }, task.name),
      ),
      el(
        "div",
        { class: "meta" },
        el(
          "span",
          { class: "program" },
          el("span", {}, task.program ?? ""),
          scope === "all" ? el("span", { class: `spr${task.current ? " now" : ""}` }, task.sprint ?? "No sprint") : null,
        ),
        el("span", { class: `due${tone}` }, el("span", { class: "when" }, dateText(task)), relativeText(task) ? el("span", { class: "rel" }, relativeText(task)) : null),
      ),
      statusPill(task, statuses),
    );
  });

  const list = el(
    "div",
    { class: "list", role: "list" },
    head,
    ...(rows.length ? rows : [el("p", { class: "empty" }, "No tasks match. Try another filter.")]),
  );

  const ticked = [...view.selected];
  let bar: HTMLElement | null = null;
  if (ticked.length) {
    const move = el(
      "select",
      { "aria-label": "Move ticked tasks to", disabled: view.busy },
      el("option", { value: "" }, "Move to…"),
      ...statuses.map((s) => el("option", { value: s.id }, s.name)),
    );
    move.addEventListener("change", () => move.value && setStatus(ticked, move.value));
    bar = el(
      "div",
      { class: `bar${barShown ? "" : " enter"}` },
      el("span", { class: "picked" }, `${ticked.length} selected`),
      el("button", { class: "clear", onclick: () => (view.selected.clear(), render()) }, "Clear"),
      move,
      el(
        "button",
        { class: "done", disabled: view.busy || !doneStatusId, onclick: () => doneStatusId && setStatus(ticked, doneStatusId) },
        view.busy ? "Saving…" : "Mark done",
      ),
    );
  }

  barShown = !!bar;
  app.replaceChildren(top, ...gauge(tasks), tools, list, ...(bar ? [bar] : []));
}

// --- Start --------------------------------------------------------------------------

async function load(first: boolean): Promise<void> {
  try {
    const data = await api<Board & { notLinked?: boolean; message?: string }>(`board?scope=${view.scope}`);
    if (data.notLinked) {
      message("Not linked yet", data.message ?? "Ask a server admin to link you.");
      return;
    }
    board = data;
    render();
  } catch (error) {
    const err = error as ApiError;
    if (first || err.signIn) {
      if (err.signIn) sessionStorage.removeItem(LINK_KEY);
      message(err.signIn ? "Sign-in needed" : "Couldn't load your tasks", err.message, err.signIn ? undefined : el("button", { onclick: () => start() }, "Try again"));
    } else {
      toast(err.message, "error");
    }
  }
}

async function start(): Promise<void> {
  message("Loading your tasks…", "");
  try {
    await signIn();
  } catch (error) {
    message("Sign-in needed", (error as Error).message || "Discord didn't finish signing you in. Close the board and open it again.");
    return;
  }
  await load(true);
}

start();
