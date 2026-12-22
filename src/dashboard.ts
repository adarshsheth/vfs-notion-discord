/** What members see: the posted dashboard and their private task list. */

import { isLate, taskUrl } from "./notion.ts";
import type { RosterEntry, StatusOption, Task } from "./notion.ts";

export const VIEW_BUTTON = "taskbot:view";
export const PICK_TASK = "taskbot:task";
export const PICK_STATUS = "taskbot:status:"; // followed by the task ID
export const REFRESH = "taskbot:refresh";

const MAX_OPTIONS = 25; // Discord's limit for a dropdown
const MAX_DESCRIPTION = 4000; // Discord allows 4096
const COLOR = 0x5865f2;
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

export function dashboardMessage() {
  return {
    embeds: [
      {
        title: "📋 Task Dashboard",
        description: "See and update your open tasks for the current sprint. Only you can see your list.",
        color: COLOR,
      },
    ],
    components: [
      {
        type: 1,
        components: [{ type: 2, style: 1, custom_id: VIEW_BUTTON, label: "View My Tasks", emoji: { name: "📋" } }],
      },
    ],
  };
}

export function taskLine(task: Task, now: Date, timezone: string): string {
  const details = [task.program, task.status].filter(Boolean).join(" · ");
  let line = `**[${linkText(task.name)}](${taskUrl(task.id)})**\n${details}`;
  if (task.deadline) {
    const { value, hasTime } = task.deadline;
    // Date-only deadlines are shown as written, so everyone sees the same day
    const when = hasTime
      ? `<t:${Math.floor(Date.parse(value) / 1000)}:f>`
      : `${MONTHS[Number(value.slice(5, 7)) - 1]} ${Number(value.slice(8, 10))}`;
    line += isLate(task, now, timezone) ? ` · 🚨 Late, was due ${when}` : ` · Due ${when}`;
  }
  return line;
}

export function tasksEmbed(
  member: RosterEntry,
  tasks: Task[] | null,
  now: Date,
  timezone: string,
  notice?: string,
) {
  const embed: any = { title: `${shorten(member.name, 80)}'s tasks`, color: COLOR };
  if (tasks === null) {
    embed.description = "There's no current sprint in Notion right now.";
  } else if (!tasks.length) {
    embed.description = "You have no open tasks this sprint. 🎉";
  } else {
    const shown: string[] = [];
    let length = 0;
    for (const task of tasks.slice(0, MAX_OPTIONS)) {
      const line = taskLine(task, now, timezone);
      if (length + line.length + 2 > MAX_DESCRIPTION) break;
      shown.push(line);
      length += line.length + 2;
    }
    embed.description = shown.join("\n\n");
    const hidden = tasks.length - shown.length;
    if (hidden) embed.footer = { text: `${hidden} more in Notion. Finish some of these to see them here.` };
  }
  if (notice) embed.fields = [{ name: "Update", value: shorten(notice, 1000) }];
  return embed;
}

export function taskComponents(tasks: Task[], statuses: StatusOption[], selectedId?: string) {
  const rows: any[] = [];
  const listed = tasks.slice(0, MAX_OPTIONS);
  if (listed.length) {
    rows.push({
      type: 1,
      components: [
        {
          type: 3,
          custom_id: PICK_TASK,
          placeholder: "Update a task…",
          options: listed.map((task) => ({
            label: shorten(task.name, 100),
            value: task.id,
            description: shorten([task.program, task.status].filter(Boolean).join(" · "), 100),
            default: task.id === selectedId,
          })),
        },
      ],
    });
  }
  const selected = listed.find((task) => task.id === selectedId);
  if (selected) {
    rows.push({
      type: 1,
      components: [
        {
          type: 3,
          custom_id: PICK_STATUS + selected.id,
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
  rows.push({
    type: 1,
    components: [{ type: 2, style: 2, custom_id: REFRESH, label: "Refresh", emoji: { name: "🔄" } }],
  });
  return rows;
}
