/** What every task view shares: the task's shape, its dates and colours, and the gauge. */

import { el } from "./dom.ts";
import { mergeStatuses } from "../src/statuses.ts";
import type { StatusOption } from "../src/statuses.ts";

export type Status = StatusOption;
/** Each database's own statuses */
export type StatusLists = Record<string, Status[]>;
export interface Task {
  id: string;
  name: string;
  url: string;
  program: string | null;
  team: string | null;
  subteams: string[];
  /** Which database it's in, for its statuses and sprints */
  board: string;
  subtasks: string | null;
  partOf: string | null;
  status: string;
  deadline: { value: string; hasTime: boolean } | null;
  late: boolean;
  daysLeft: number | null;
  sprint: string | null;
  current: boolean;
}

/** The statuses to offer for several tasks at once: the ones their databases have between them. */
export function statusesFor(lists: StatusLists, boards: Iterable<string>): Status[] {
  const some = [...new Set(boards)].flatMap((board) => (lists[board] ? [lists[board]] : []));
  return mergeStatuses(some.length ? some : Object.values(lists));
}

/** "VFD SUAS, Structures", or just the program */
export const programText = (task: Task): string =>
  [[task.program, task.team].filter(Boolean).join(" "), ...task.subteams].filter(Boolean).join(", ");

/** How it fits with other tasks: "Part of Wing report", "1 of 2 subtasks done". */
export const subtaskText = (task: Task): string =>
  [task.partOf ? `Part of ${task.partOf}` : "", task.subtasks ? `${task.subtasks} subtasks done` : ""].filter(Boolean).join(", ");

// --- Dates ---------------------------------------------------------------------------

export function dateText(task: Task): string {
  if (!task.deadline) return "No deadline";
  const { value, hasTime } = task.deadline;
  return hasTime
    ? new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : new Date(`${value.slice(0, 10)}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

export function relativeText(task: Task): string {
  const d = task.daysLeft;
  if (d === null) return "";
  if (task.late) return d < 0 ? `${-d} ${d === -1 ? "day" : "days"} late` : "Late today";
  if (d === 0) return "Today";
  if (d === 1) return "Tomorrow";
  return d <= 7 ? `In ${d} days` : "";
}

export type When = "all" | "late" | "week" | "later" | "none";
export function whenOf(task: Task): Exclude<When, "all"> {
  if (!task.deadline) return "none";
  if (task.late) return "late";
  return task.daysLeft !== null && task.daysLeft <= 7 ? "week" : "later";
}
export const WHEN: [Exclude<When, "all">, string, string][] = [
  ["late", "Late", "var(--late)"],
  ["week", "This week", "var(--soon)"],
  ["later", "Later", "var(--later)"],
  ["none", "No deadline", "var(--none)"],
];

export function sortKey(task: Task): number {
  if (!task.deadline) return Infinity;
  const { value, hasTime } = task.deadline;
  return Date.parse(hasTime ? value : `${value.slice(0, 10)}T23:59:59Z`);
}

/** Notion's status colours, as dots. */
const DOTS: Record<string, string> = {
  default: "#9a9ba3", gray: "#9a9ba3", brown: "#b08d74", orange: "#e59a5b", yellow: "#d9b44a",
  green: "#5bbf8a", blue: "#6aa6f0", purple: "#a98bf0", pink: "#e58ab8", red: "#f2766b",
};
export function dotFor(status: Status | undefined): string {
  if (status?.color && DOTS[status.color]) return DOTS[status.color];
  if (status?.isDone) return DOTS.green;
  return /progress|doing|review/i.test(status?.name ?? "") ? DOTS.blue : DOTS.gray;
}

/** The coloured bar and its legend, which also filters by deadline. */
export function gauge(tasks: Task[], when: When, onPick: (when: When) => void): HTMLElement[] {
  const counts = Object.fromEntries(WHEN.map(([key]) => [key, tasks.filter((t) => whenOf(t) === key).length]));
  const bar = el(
    "div",
    { class: `gauge${when !== "all" ? " focused" : ""}`, "aria-hidden": "true" },
    ...WHEN.filter(([key]) => counts[key]).map(([key, , color]) => {
      const part = el("span", { class: when === key ? "on" : "" });
      part.style.flexGrow = String(counts[key]);
      part.style.background = color;
      return part;
    }),
  );
  const pick = (key: When) => () => onPick(when === key ? "all" : key);
  const legend = el(
    "ul",
    { class: "legend", "aria-label": "Filter by deadline" },
    el(
      "li",
      {},
      el(
        "button",
        { class: when === "all" ? "on" : "", "aria-pressed": String(when === "all"), onclick: pick("all") },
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
          { class: when === key ? "on" : "", "aria-pressed": String(when === key), onclick: pick(key) },
          swatch,
          el("span", { class: "label" }, label),
          el("span", { class: "n" }, String(counts[key])),
        ),
      );
    }),
  );
  return [bar, legend];
}
