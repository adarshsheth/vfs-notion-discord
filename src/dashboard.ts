/** What members see: the posted dashboard and their private task card. */

import { IS_COMPONENTS_V2 } from "./discord.ts";
import { daysUntil, isHelping, isLate, sprintNames, taskUrl } from "./notion.ts";
import type { RosterEntry, Sprint, StatusOption, Task } from "./notion.ts";

/** "Legacy View": the task card in Discord. The ID is older than the name, so posted dashboards keep working. */
export const VIEW_BUTTON = "taskbot:view";
/** "Deep View": the full task board, as a private web page or a Discord Activity */
export const DEEP_BUTTON = "taskbot:deep";
/** Buttons and menus on the task card. Each ID carries the page shown, and maybe a task ID. */
const CARD = "taskbot:v2:";
export const Action = {
  Page: "page", // also Refresh, which keeps the page
  Refresh: "refresh",
  Done: "done",
  Pick: "pick",
  Status: "status",
  Bulk: "bulk", // opens the "Mark tasks done" pop-up
  BulkSubmit: "bulkdone",
} as const;
export const CHECKBOXES = "taskbot:v2:checked";

/** 7 tasks keep the card under Discord's 40-component limit with every control showing. */
export const PAGE_SIZE = 7;
const MAX_OPTIONS = 25; // Discord's limit for a dropdown
const MAX_CHECKBOXES = 10; // Discord's limit for a checkbox group
const BLURPLE = 0x5865f2;
const AMBER = 0xe2b04a;
const RED = 0xed4245;
const GREEN = 0x57f287;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function shorten(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

export function escapeMarkdown(text: string): string {
  return text.replace(/([\\*_~`|>#-])/g, "\\$1");
}

/** Make a task name safe to put inside a Markdown link. */
export function linkText(name: string): string {
  return escapeMarkdown(shorten(name, 80).replace(/\s+/g, " ").replace(/\[/g, "(").replace(/\]/g, ")"));
}

export function cardId(action: string, page: number, taskId?: string): string {
  return `${CARD}${action}:${page}${taskId ? `:${taskId}` : ""}`;
}

/** Read a card ID back, or undefined if it isn't one. */
export function parseCardId(id: string): { action: string; page: number; taskId?: string } | undefined {
  if (!id.startsWith(CARD)) return undefined;
  const [action, page, taskId] = id.slice(CARD.length).split(":");
  return { action, page: Number(page) || 0, taskId };
}

export function dashboardMessage() {
  return {
    embeds: [
      {
        title: "Task dashboard",
        description:
          "See and update your open tasks for the current sprint. Only you can see them.\n\n" +
          "**Legacy View** shows them here in Discord, with a Done button on each.\n" +
          "**Deep View** opens the full board, with a table, filters and checkboxes.",
        color: BLURPLE,
      },
    ],
    components: [
      {
        type: 1,
        components: [
          { type: 2, style: 2, custom_id: VIEW_BUTTON, label: "Legacy View" },
          { type: 2, style: 1, custom_id: DEEP_BUTTON, label: "Deep View" },
        ],
      },
    ],
  };
}

const text = (content: string) => ({ type: 10, content });
const separator = { type: 14, divider: true, spacing: 1 };
/** Under the card's header: the same line with more room around it, so it reads as the main break */
const headerRule = { type: 14, divider: true, spacing: 2 };

function card(accent: number, children: any[]) {
  return { flags: IS_COMPONENTS_V2, components: [{ type: 17, accent_color: accent, components: children }] };
}

/** A card with just a message, e.g. "you're not linked yet". */
export function noticeCard(content: string) {
  return card(BLURPLE, [text(content)]);
}

function when(task: Task, timezone: string): string {
  const { value, hasTime } = task.deadline!;
  // Date-only deadlines are shown as written, so everyone sees the same day
  if (!hasTime) return `${MONTHS[Number(value.slice(5, 7)) - 1]} ${Number(value.slice(8, 10))}`;
  return new Intl.DateTimeFormat("en-US", { timeZone: timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(
    new Date(value),
  );
}

type Group = "Late" | "Due this week" | "Later" | "No deadline";

function groupOf(task: Task, now: Date, timezone: string): Group {
  if (!task.deadline) return "No deadline";
  if (isLate(task, now, timezone)) return "Late";
  const days = daysUntil(task, now, timezone)!;
  return days <= 7 ? "Due this week" : "Later";
}

function relative(task: Task, now: Date, timezone: string): string {
  const days = daysUntil(task, now, timezone);
  if (days === null) return "";
  if (isLate(task, now, timezone)) return days < 0 ? `${-days} ${days === -1 ? "day" : "days"} late` : "late today";
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return days <= 7 ? `in ${days} days` : "";
}

/** The task's name as a link, and a small grey line under it. */
export function taskText(task: Task, now: Date, timezone: string, helping = false): string {
  const details: string[] = helping ? ["**Helping**"] : [];
  if (task.deadline) {
    const rel = relative(task, now, timezone);
    details.push(rel ? `${when(task, timezone)}, ${rel}` : when(task, timezone));
  }
  if (task.program) details.push(task.team ? `${task.program} ${escapeMarkdown(task.team)}` : task.program);
  if (task.subteams.length) details.push(escapeMarkdown(task.subteams.join(", ")));
  details.push(task.status);
  if (task.subtasks) details.push(`${task.subtasks} subtasks done`);
  return `[${linkText(task.name)}](${taskUrl(task.id)})\n-# ${details.join("  ·  ")}`;
}

export interface CardOptions {
  page?: number;
  selectedId?: string;
  notice?: string;
}

/**
 * Discord allows 40 components in a message. A full page uses at most:
 * container 1, header and notice 1, header rule 1, tasks 7 × 3, group labels 4, lines between groups 3,
 * two menus 4, buttons 5 = 40.
 */
export function tasksCard(
  member: RosterEntry,
  sprints: Sprint[],
  tasks: Task[] | null,
  /** The statuses a task can have: each database has its own */
  statusesFor: (task: Task) => StatusOption[],
  now: Date,
  timezone: string,
  options: CardOptions = {},
) {
  const title = `### ${escapeMarkdown(shorten(member.name, 80))}'s tasks`;
  const notice = options.notice ? [text(shorten(options.notice, 500))] : [];
  const refresh = (page: number) => ({
    type: 1,
    components: [{ type: 2, style: 2, custom_id: cardId(Action.Refresh, page), label: "Refresh" }],
  });
  if (tasks === null) {
    return card(BLURPLE, [text(`${title}\nThere's no current sprint in Notion right now.`), ...notice, refresh(0)]);
  }
  if (!tasks.length) {
    return card(GREEN, [text(`${title}\nNothing open this sprint. Enjoy it.`), ...notice, refresh(0)]);
  }

  const pages = Math.ceil(tasks.length / PAGE_SIZE);
  const page = Math.min(Math.max(options.page ?? 0, 0), pages - 1);
  const shown = tasks.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const late = tasks.filter((t) => isLate(t, now, timezone)).length;
  const soon = tasks.filter((t) => groupOf(t, now, timezone) === "Due this week").length;
  const sprintName = sprintNames(sprints) ?? "This sprint";
  const summary = [`${tasks.length} open`];
  if (late) summary.push(`${late} late`);
  if (pages > 1) summary.push(`page ${page + 1} of ${pages}`);

  // The notice shares the header's text block, to stay inside Discord's 40 components
  const header = `${title}\n**${escapeMarkdown(sprintName)}**, ${summary.join(", ")}`;
  const children: unknown[] = [text(options.notice ? `${header}\n\n${shorten(options.notice, 500)}` : header), headerRule];
  let group: Group | undefined;
  for (const task of shown) {
    const next = groupOf(task, now, timezone);
    if (next !== group) {
      // A line across the card between groups; the first group sits under the header rule
      if (group) children.push(separator);
      group = next;
      children.push(text(`-# **${group}**`));
    }
    if (isHelping(task, member)) {
      children.push(text(taskText(task, now, timezone, true)));
      continue;
    }
    children.push({
      type: 9,
      components: [text(taskText(task, now, timezone))],
      accessory: { type: 2, style: 2, custom_id: cardId(Action.Done, page, task.id), label: "Done" },
    });
  }

  // Only whoever is responsible for a task can change it
  const own = shown.filter((task) => !isHelping(task, member));
  const selected = own.find((t) => t.id === options.selectedId);
  // Discord refuses a menu with nothing in it
  if (own.length) children.push({
    type: 1,
    components: [
      {
        type: 3,
        custom_id: cardId(Action.Pick, page),
        placeholder: "Change a task's status…",
        options: own.map((task) => ({
          label: shorten(task.name, 100),
          value: task.id,
          description: shorten([task.program, task.status].filter(Boolean).join(" · "), 100),
          default: task.id === selected?.id,
        })),
      },
    ],
  });
  if (selected) {
    children.push({
      type: 1,
      components: [
        {
          type: 3,
          custom_id: cardId(Action.Status, page, selected.id),
          placeholder: shorten(`Set “${selected.name}” to…`, 150),
          options: statusesFor(selected).slice(0, MAX_OPTIONS).map((status) => ({
            label: shorten(status.name, 100),
            value: status.id,
            ...(status.name === selected.status ? { description: "Current status" } : {}),
          })),
        },
      ],
    });
  }
  const buttons: unknown[] = [
    ...(own.length ? [{ type: 2, style: 1, custom_id: cardId(Action.Bulk, page), label: "Mark several done" }] : []),
    { type: 2, style: 2, custom_id: cardId(Action.Refresh, page), label: "Refresh" },
  ];
  if (pages > 1) {
    buttons.push(
      { type: 2, style: 2, custom_id: cardId(Action.Page, page - 1), label: "Previous", disabled: page === 0 },
      { type: 2, style: 2, custom_id: cardId(Action.Page, page + 1), label: "Next", disabled: page === pages - 1 },
    );
  }
  children.push({ type: 1, components: buttons });
  // The stripe down the side says how the sprint is going at a glance
  return card(late ? RED : soon ? AMBER : BLURPLE, children);
}

/** The tasks shown on a card, read back from the message Discord sends with a click. */
export function cardTasks(message: any): { id: string; name: string }[] {
  const found: { id: string; name: string }[] = [];
  const walk = (components: any[] = []) => {
    for (const c of components) {
      if (c.type === 9) {
        const parsed = parseCardId(c.accessory?.custom_id ?? "");
        const match = String(c.components?.[0]?.content ?? "").match(/^(?:\*\*)?\[(.*?)\]\(/);
        if (parsed?.action === Action.Done && parsed.taskId) {
          found.push({ id: parsed.taskId, name: match ? match[1].replace(/\\(.)/g, "$1") : "A task" });
        }
      }
      walk(c.components);
    }
  };
  walk(message?.components);
  return found;
}

/** The "Mark tasks done" pop-up, with a checkbox for each task on the card. */
export function bulkDoneModal(tasks: { id: string; name: string }[], page: number) {
  const listed = tasks.slice(0, MAX_CHECKBOXES);
  return {
    custom_id: cardId(Action.BulkSubmit, page),
    title: "Mark tasks done",
    components: [
      {
        type: 18,
        label: "Which tasks have you finished?",
        description: "Tick each one. They'll be set to Done in Notion.",
        component: {
          type: 22,
          custom_id: CHECKBOXES,
          options: listed.map((task) => ({ value: task.id, label: shorten(task.name, 100) })),
          min_values: 1,
          max_values: listed.length,
          required: true,
        },
      },
    ],
  };
}

/** The ticked task IDs from a submitted pop-up. */
export function checkedTasks(data: any): string[] {
  const values: string[] = [];
  const walk = (components: any[] = []) => {
    for (const c of components) {
      if (c.custom_id === CHECKBOXES) values.push(...(c.values ?? []));
      if (c.component) walk([c.component]);
      walk(c.components);
    }
  };
  walk(data?.components);
  return values;
}
