/**
 * Deep View: the full task board. The same page runs two ways:
 *   - in the browser, from a private link (#t=…) the Deep View button makes
 *   - inside Discord as an Activity, signing in with Discord's one-click authorize prompt
 * It talks to the Worker's API at api/… (see src/deep.ts).
 */

import { DiscordSDK } from "@discord/embedded-app-sdk";
import { openAssign } from "./assign.ts";
import { el } from "./dom.ts";
import { closeProgram, openProgram } from "./program.ts";
import { dateText, dotFor, gauge, programText, relativeText, sortKey, statusesFor, subtaskText, whenOf } from "./tasks.ts";
import type { Status, StatusLists, Task, When } from "./tasks.ts";
import { doneStatus } from "../src/statuses.ts";

interface MyTask extends Task {
  /** Someone else is responsible, so only they or a lead can change it */
  helping: boolean;
  owner: string | null;
}
interface Board {
  member: { name: string };
  scope: Scope;
  sprint: string | null;
  statuses: StatusLists;
  tasks: MyTask[] | null;
  /** Leads also get the Program and Assign tabs */
  isLead: boolean;
}

const MAX_PER_REQUEST = 15;
const LINK_KEY = "deep-view-link";
const params = new URLSearchParams(location.search);
// Discord adds these when it opens the page as an Activity
const inDiscord = params.has("frame_id") && params.has("instance_id");
document.documentElement.classList.toggle("in-discord", inDiscord);
document.documentElement.classList.toggle("in-discord-app", inDiscord && params.get("platform") === "mobile");

let auth = "";
let sdk: DiscordSDK | undefined;
let board: Board | null = null;
type Scope = "current" | "all";
const SCOPE_KEY = "deep-view-scope";

const view = {
  tab: "mine" as "mine" | "program" | "assign",
  scope: (sessionStorage.getItem(SCOPE_KEY) === "all" ? "all" : "current") as Scope,
  when: "all" as When,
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

function toast(message: string, kind: "ok" | "error" = "ok", action?: { label: string; run: () => void }): void {
  const hide = () => {
    toastArea.className = "toast";
    toastArea.replaceChildren(); // So a hidden button can't be reached with Tab
  };
  toastArea.replaceChildren(
    message,
    ...(action ? [el("button", { type: "button", onclick: () => (hide(), action.run()) }, action.label)] : []),
  );
  toastArea.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(hide, action ? 10_000 : 6000);
}

function message(title: string, body: string, action?: HTMLElement): void {
  app.replaceChildren(el("div", { class: "message" }, el("h1", {}, title), el("p", {}, body), action));
}

// --- Filtering and sorting ----------------------------------------------------------

type SortKey = "deadline" | "name" | "program" | "status";

function shownTasks(tasks: MyTask[]): MyTask[] {
  const search = view.search.trim().toLowerCase();
  const picked = tasks.filter((t) => {
    if (search && !`${t.name} ${programText(t)} ${t.status} ${t.sprint ?? ""} ${t.partOf ?? ""}${t.helping ? " helping" : ""}`.toLowerCase().includes(search)) return false;
    if (view.when !== "all" && whenOf(t) !== view.when) return false;
    return view.program === "all" || t.program === view.program;
  });
  const text = (t: Task) =>
    view.sort === "name" ? t.name : view.sort === "program" ? (programText(t) || "￿") : t.status;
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
  const status = Object.values(board.statuses).flat().find((s) => s.id === statusId);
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

function statusPill(task: MyTask, statuses: Status[]): HTMLElement {
  const current = statuses.find((s) => s.name === task.status);
  const select = el(
    "select",
    {
      "aria-label": `Status of ${task.name}`,
      disabled: view.busy || task.helping,
      title: task.helping ? "You're helping, so whoever is responsible changes this" : undefined,
    },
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

/** "My tasks", "Program" and "Assign", for leads only. Everyone else has just the one view. */
function tabs(): HTMLElement | null {
  if (!board?.isLead) return null;
  const tab = (key: typeof view.tab, label: string) =>
    el("button", { class: view.tab === key ? "on" : "", "aria-current": view.tab === key ? "page" : undefined, onclick: () => switchTab(key) }, label);
  return el("nav", { class: "tabs", "aria-label": "Views" }, tab("mine", "My tasks"), tab("program", "Program"), tab("assign", "Assign"));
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

async function switchTab(tab: typeof view.tab, program?: string): Promise<void> {
  if (view.tab === tab || view.busy) return;
  closeProgram();
  view.tab = tab;
  barShown = false;
  if (tab === "mine") {
    render();
    await load(false); // Pick up anything they just assigned themselves
    return;
  }
  try {
    if (tab === "program") {
      await openProgram({ root: app, tabs, api, toast, openLink, assign: (name) => switchTab("assign", name) });
    } else {
      await openAssign({ root: app, header: assignHeader, api, toast }, program);
    }
  } catch (error) {
    if (view.tab !== tab) return;
    closeProgram();
    view.tab = "mine";
    render();
    toast((error as Error).message, "error");
  }
}

function render(): void {
  if (!board || view.tab !== "mine") return;
  const { member, sprint, statuses, tasks, scope } = board;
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

  for (const id of view.selected) if (!tasks.some((t) => t.id === id && !t.helping)) view.selected.delete(id);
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

  const own = shown.filter((t) => !t.helping);
  const allTicked = own.length > 0 && own.every((t) => view.selected.has(t.id));
  const tickAll = el("input", {
    type: "checkbox",
    "aria-label": "Tick every task shown",
    checked: allTicked,
    disabled: view.busy || !own.length,
  });
  tickAll.addEventListener("change", () => {
    for (const t of own) tickAll.checked ? view.selected.add(t.id) : view.selected.delete(t.id);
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
      disabled: view.busy || task.helping,
    });
    tick.addEventListener("change", () => {
      tick.checked ? view.selected.add(task.id) : view.selected.delete(task.id);
      render();
    });
    const tone = task.late ? " late" : !task.deadline ? " none" : task.daysLeft !== null && task.daysLeft <= 2 ? " soon" : "";
    const notes = subtaskText(task);
    return el(
      "div",
      { class: `row task${view.selected.has(task.id) ? " ticked" : ""}` },
      el("span", { class: "tick" }, tick),
      el(
        "div",
        { class: "name" },
        el("a", { href: task.url, target: "_blank", rel: "noopener", onclick: (e: MouseEvent) => openLink(e, task.url) }, task.name),
        task.helping || notes
          ? el(
              "span",
              { class: "small" },
              task.helping ? el("span", { class: "helping" }, task.owner ? `Helping ${task.owner}` : "Helping") : null,
              task.helping && notes ? `, ${notes}` : notes,
            )
          : null,
      ),
      el(
        "div",
        { class: "meta" },
        el(
          "span",
          { class: "program" },
          el("span", {}, programText(task)),
          scope === "all" ? el("span", { class: `spr${task.current ? " now" : ""}` }, task.sprint ?? "No sprint") : null,
        ),
        el("span", { class: `due${tone}` }, el("span", { class: "when" }, dateText(task)), relativeText(task) ? el("span", { class: "rel" }, relativeText(task)) : null),
      ),
      statusPill(task, statuses[task.board] ?? []),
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
    const offered = statusesFor(statuses, tasks.filter((t) => view.selected.has(t.id)).map((t) => t.board));
    const done = doneStatus(offered);
    const move = el(
      "select",
      { "aria-label": "Move ticked tasks to", disabled: view.busy },
      el("option", { value: "" }, "Move to…"),
      ...offered.map((s) => el("option", { value: s.id }, s.name)),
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
        { class: "done", disabled: view.busy || !done, onclick: () => done && setStatus(ticked, done.id) },
        view.busy ? "Saving…" : "Mark done",
      ),
    );
  }

  barShown = !!bar;
  app.replaceChildren(top, ...gauge(tasks, view.when, (when) => ((view.when = when), render())), tools, list, ...(bar ? [bar] : []));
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
