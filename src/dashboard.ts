/** What members see: the posted dashboard and their private task card. */

import { IS_COMPONENTS_V2 } from "./discord.ts";
import { isLate, taskUrl } from "./notion.ts";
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

/** 8 tasks keep the card under Discord's 40-component limit with every control showing. */
export const PAGE_SIZE = 8;
const MAX_OPTIONS = 25; // Discord's limit for a dropdown
const MAX_CHECKBOXES = 10; // Discord's limit for a checkbox group
const BLURPLE = 0x5865f2;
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
        title: "📋 Task Dashboard",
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
          { type: 2, style: 2, custom_id: VIEW_BUTTON, label: "Legacy View", emoji: { name: "📋" } },
          { type: 2, style: 1, custom_id: DEEP_BUTTON, label: "Deep View", emoji: { name: "🔎" } },
        ],
      },
    ],
  };
}

const text = (content: string) => ({ type: 10, content });
const separator = { type: 14, divider: true, spacing: 1 };

function card(accent: number, children: any[]) {
  return { flags: IS_COMPONENTS_V2, components: [{ type: 17, accent_color: accent, components: children }] };
}

/** A card with just a message, e.g. "you're not linked yet". */
export function noticeCard(content: string) {
  return card(BLURPLE, [text(content)]);
}

function when(task: Task): string {
  const { value, hasTime } = task.deadline!;
  // Date-only deadlines are shown as written, so everyone sees the same day
  return hasTime
    ? `<t:${Math.floor(Date.parse(value) / 1000)}:f>`
    : `${MONTHS[Number(value.slice(5, 7)) - 1]} ${Number(value.slice(8, 10))}`;
}

/** The task's name as a link, and a small grey line under it. */
export function taskText(task: Task, now: Date, timezone: string): string {
  const details: string[] = [];
  if (task.deadline) details.push(isLate(task, now, timezone) ? `🚨 Late, was due ${when(task)}` : `Due ${when(task)}`);
  else details.push("No deadline");
  if (task.program) details.push(task.program);
  details.push(task.status);
  return `**[${linkText(task.name)}](${taskUrl(task.id)})**\n-# ${details.join(" · ")}`;
}

export interface CardOptions {
  page?: number;
  selectedId?: string;
  notice?: string;
}

export function tasksCard(
  member: RosterEntry,
  sprints: Sprint[],
  tasks: Task[] | null,
  statuses: StatusOption[],
  now: Date,
  timezone: string,
  options: CardOptions = {},
) {
  const title = `### 📋 ${escapeMarkdown(shorten(member.name, 80))}'s tasks`;
  const notice = options.notice ? [text(shorten(options.notice, 500))] : [];
  const refresh = (page: number) => ({
    type: 1,
    components: [{ type: 2, style: 2, custom_id: cardId(Action.Refresh, page), label: "Refresh", emoji: { name: "🔄" } }],
  });
  if (tasks === null) {
    return card(BLURPLE, [text(`${title}\nThere's no current sprint in Notion right now.`), ...notice, refresh(0)]);
  }
  if (!tasks.length) {
    return card(GREEN, [text(`${title}\nYou have no open tasks this sprint. 🎉`), ...notice, refresh(0)]);
  }

  const pages = Math.ceil(tasks.length / PAGE_SIZE);
  const page = Math.min(Math.max(options.page ?? 0, 0), pages - 1);
  const shown = tasks.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const late = tasks.filter((t) => isLate(t, now, timezone)).length;
  const sprintName = sprints.map((s) => s.name).join(" & ") || "This sprint";
  const summary = [`**${escapeMarkdown(sprintName)}**`, `${tasks.length} open`];
  if (late) summary.push(`🚨 ${late} late`);
  if (pages > 1) summary.push(`page ${page + 1} of ${pages}`);

  const children: unknown[] = [text(`${title}\n${summary.join(" · ")}`), ...notice, separator];
  for (const task of shown) {
    children.push({
      type: 9,
      components: [text(taskText(task, now, timezone))],
      accessory: { type: 2, style: 3, custom_id: cardId(Action.Done, page, task.id), label: "Done", emoji: { name: "✅" } },
    });
  }
  children.push(separator);

  const selected = shown.find((t) => t.id === options.selectedId);
  children.push({
    type: 1,
    components: [
      {
        type: 3,
        custom_id: cardId(Action.Pick, page),
        placeholder: "Change a task's status…",
        options: shown.map((task) => ({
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
          options: statuses.slice(0, MAX_OPTIONS).map((status) => ({
            label: shorten(status.name, 100),
            value: status.id,
            ...(status.isDone ? { emoji: { name: "✅" } } : {}),
            ...(status.name === selected.status ? { description: "Current status" } : {}),
          })),
        },
      ],
    });
  }
  const buttons: unknown[] = [
    { type: 2, style: 1, custom_id: cardId(Action.Bulk, page), label: "Mark several done", emoji: { name: "☑️" } },
    { type: 2, style: 2, custom_id: cardId(Action.Refresh, page), label: "Refresh", emoji: { name: "🔄" } },
  ];
  if (pages > 1) {
    buttons.push(
      { type: 2, style: 2, custom_id: cardId(Action.Page, page - 1), emoji: { name: "◀️" }, disabled: page === 0 },
      { type: 2, style: 2, custom_id: cardId(Action.Page, page + 1), emoji: { name: "▶️" }, disabled: page === pages - 1 },
    );
  }
  children.push({ type: 1, components: buttons });
  return card(late ? RED : BLURPLE, children);
}

/** The tasks shown on a card, read back from the message Discord sends with a click. */
export function cardTasks(message: any): { id: string; name: string }[] {
  const found: { id: string; name: string }[] = [];
  const walk = (components: any[] = []) => {
    for (const c of components) {
      if (c.type === 9) {
        const parsed = parseCardId(c.accessory?.custom_id ?? "");
        const match = String(c.components?.[0]?.content ?? "").match(/^\*\*\[(.*?)\]\(/);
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
