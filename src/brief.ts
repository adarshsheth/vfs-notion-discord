/**
 * Weekly briefs: a summary of a sub-team's tasks, posted on the schedule set in
 * bot.config.ts. The Worker checks every 15 minutes whether any brief is due.
 */

import settings from "../bot.config.ts";
import { todayIn, UserError } from "./config.ts";
import type { Env } from "./config.ts";
import { escapeMarkdown, linkText } from "./dashboard.ts";
import { discord, DiscordError } from "./discord.ts";
import { boardFor, isLate, sprintNames, taskUrl } from "./notion.ts";
import type { Notion, RosterEntry, Sprint, Task } from "./notion.ts";
import { DAYS, parseTime, SECTIONS } from "./settings.ts";
import type { Brief, Day } from "./settings.ts";

/** How often the Worker's cron runs, from wrangler.jsonc. */
export const CHECK_EVERY_MINUTES = 15;

const COLOR = 0x5865f2;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FIELD_LIMIT = 1024; // Discord's limit for one embed field

// --- When to send -----------------------------------------------------------------

/** The weekday and minutes after midnight at this moment, in the team's timezone. */
export function localClock(at: Date, timezone: string): { day: Day; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return { day: part("weekday") as Day, minutes: Number(part("hour")) * 60 + Number(part("minute")) };
}

/** Briefs whose time falls in the 15 minutes starting at this check. */
export function dueBriefs(briefs: Brief[], at: Date, timezone: string): Brief[] {
  const now = localClock(at, timezone);
  return briefs.filter((brief) => {
    const time = parseTime(brief.time);
    return (
      !!brief.channel &&
      time !== undefined &&
      brief.days.includes(now.day) &&
      now.minutes >= time &&
      now.minutes < time + CHECK_EVERY_MINUTES
    );
  });
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

// --- What to send ------------------------------------------------------------------

export interface BriefData {
  sprints: Sprint[];
  open: Task[];
  /** undefined when the Tasks database has no Completed On column */
  finished?: Task[];
  roster: RosterEntry[];
  /** Which database a program's tasks are in */
  boardOf: (program: string) => string;
}

/** Everything any brief needs, read once so several briefs cost the same as one. */
export async function loadBriefData(notion: Notion, briefs: Brief[], now = new Date()): Promise<BriefData> {
  const lookBack = Math.max(7, ...briefs.map((b) => b.lookBackDays ?? 7));
  const sprints = await notion.currentSprints();
  const [schemas, open, finished, roster] = await Promise.all([
    notion.schemas(),
    notion.unfinishedTasks(sprints),
    notion.finishedSince(addDays(notion.today(now), -lookBack)),
    notion.roster(),
  ]);
  return { sprints, open, finished, roster, boardOf: (program) => boardFor(schemas, program).key };
}

function shortDate(date: string): string {
  return `${MONTHS[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8, 10))}`;
}

function deadlineText(task: Task): string {
  const { value, hasTime } = task.deadline!;
  return hasTime ? `<t:${Math.floor(Date.parse(value) / 1000)}:f>` : shortDate(value);
}

/** The deadline's date in the team's timezone. */
function deadlineDay(task: Task, timezone: string): string {
  const { value, hasTime } = task.deadline!;
  return hasTime ? todayIn(timezone, new Date(value)) : value;
}

/** Lines that fit in one embed field, ending with how many were left out. */
function fitLines(lines: string[], empty: string): string {
  if (!lines.length) return empty;
  let text = "";
  for (let i = 0; i < lines.length; i++) {
    const more = `\n…and ${lines.length - i} more in Notion`;
    const next = text ? `${text}\n${lines[i]}` : lines[i];
    if (next.length + (i < lines.length - 1 ? more.length : 0) > FIELD_LIMIT) return text + more;
    text = next;
  }
  return text;
}

function inBrief(brief: Brief, task: Task): boolean {
  if (!brief.programs?.length) return true;
  const program = task.program?.toLowerCase();
  return !!program && brief.programs.some((p) => p.toLowerCase() === program);
}

const dayList = (days: Day[]) =>
  days.length === 7 ? "Every day" : `Every ${[...days].sort((a, b) => DAYS.indexOf(a) - DAYS.indexOf(b)).join(", ")}`;

export function briefMessage(brief: Brief, data: BriefData, now: Date, timezone: string, ping = brief.pingPeople) {
  const today = todayIn(timezone, now);
  const lookAhead = brief.lookAheadDays ?? 7;
  const lookBack = brief.lookBackDays ?? 7;
  const people = new Map<string, RosterEntry>();
  for (const entry of data.roster) for (const id of entry.notionUserIds) people.set(id, entry);

  /** Who is responsible for a task: a Discord mention when linked, else their name. */
  const who = (task: Task): string[] => {
    const names = task.assigneeIds.map((id, i) => {
      const entry = people.get(id);
      if (entry?.discordId) return `<@${entry.discordId}>`;
      return escapeMarkdown(entry?.name ?? task.assigneeNames[i] ?? "someone");
    });
    return names.length ? names : ["Unassigned"];
  };
  const link = (task: Task) => `[${linkText(task.name)}](${taskUrl(task.id)})`;

  const open = data.open.filter((task) => inBrief(brief, task));
  const late = open.filter((task) => isLate(task, now, timezone));
  const soonest = addDays(today, lookAhead);
  const dueSoon = open.filter(
    (task) => task.deadline && !isLate(task, now, timezone) && deadlineDay(task, timezone) <= soonest,
  );
  const since = addDays(today, -lookBack);
  const finished = data.finished?.filter((task) => inBrief(brief, task) && (task.completedOn ?? "") >= since);

  const fields: { name: string; value: string }[] = [];
  for (const section of brief.show ?? SECTIONS) {
    if (section === "late") {
      fields.push({
        name: `🚨 Late (${late.length})`,
        value: fitLines(late.map((t) => `${link(t)} · ${who(t).join(", ")} · was due ${deadlineText(t)}`), "Nothing late. 🎉"),
      });
    } else if (section === "dueSoon") {
      fields.push({
        name: `📅 Due in the next ${lookAhead} days (${dueSoon.length})`,
        value: fitLines(
          dueSoon.map((t) => `${link(t)} · ${who(t).join(", ")} · ${t.status} · due ${deadlineText(t)}`),
          "Nothing due.",
        ),
      });
    } else if (section === "people") {
      const counts = new Map<string, { open: number; late: number }>();
      for (const task of open) {
        for (const name of who(task)) {
          const count = counts.get(name) ?? { open: 0, late: 0 };
          count.open++;
          if (late.includes(task)) count.late++;
          counts.set(name, count);
        }
      }
      const lines = [...counts]
        .sort(([a, x], [b, y]) => y.open - x.open || a.localeCompare(b))
        .map(([name, c]) => `${name}: ${c.open} open${c.late ? `, ${c.late} late` : ""}`);
      fields.push({ name: "👥 Open tasks by person", value: fitLines(lines, "No open tasks.") });
    } else if (section === "finished") {
      fields.push({
        name: `✅ Finished in the last ${lookBack} days (${finished?.length ?? 0})`,
        value: finished
          ? fitLines(
              finished.map((t) => `${link(t)} · ${who(t).join(", ")} · ${shortDate(t.completedOn!)}`),
              "Nothing finished yet.",
            )
          : 'The Tasks database has no "Completed On" date, so this can\'t be shown.',
      });
    }
  }

  const boards = brief.programs?.map(data.boardOf);
  const sprint = sprintNames(data.sprints.filter((s) => !boards || boards.includes(s.board)));
  const description = sprint
    ? `**${escapeMarkdown(sprint)}** · ${open.length} open · ${late.length} late`
    : "No sprint in Notion includes today, so there are no open tasks to show.";

  const lateIds = [
    ...new Set(
      late.flatMap((t) => t.assigneeIds.map((id) => people.get(id)?.discordId).filter((id): id is string => !!id)),
    ),
  ];
  const pinging = !!ping && lateIds.length > 0;
  return {
    content: pinging ? `Late tasks: ${lateIds.map((id) => `<@${id}>`).join(" ")}` : "",
    embeds: [
      {
        title: `📋 ${brief.name} brief`,
        description,
        color: COLOR,
        fields,
        footer: { text: `${dayList(brief.days)} at ${brief.time}` },
        timestamp: now.toISOString(),
      },
    ],
    allowed_mentions: pinging ? { users: lateIds } : { parse: [] },
  };
}

// --- Sending -------------------------------------------------------------------------

export async function postBrief(env: Env, brief: Brief, message: unknown): Promise<void> {
  if (!brief.channel) throw new UserError(`The "${brief.name}" brief has no channel in bot.config.ts yet.`);
  try {
    await discord("POST", `/channels/${brief.channel}/messages`, message, env.DISCORD_TOKEN);
  } catch (error) {
    if (error instanceof DiscordError && (error.status === 403 || error.status === 404)) {
      throw new UserError(
        error.status === 404
          ? `The "${brief.name}" brief's channel (${brief.channel}) doesn't exist, or the bot can't see it. Check the channel ID in bot.config.ts.`
          : `I can't post the "${brief.name}" brief in <#${brief.channel}>. Give me **View Channel**, **Send Messages** and **Embed Links** there.`,
      );
    }
    throw error;
  }
}

export function findBrief(name: string, briefs: Brief[] = settings.briefs): Brief | undefined {
  return briefs.find((b) => b.name.toLowerCase() === name.trim().toLowerCase());
}

/** Send every brief that's due now. Returns how many were due. */
export async function runBriefs(env: Env, notion: Notion, at: Date, briefs: Brief[] = settings.briefs): Promise<number> {
  const due = dueBriefs(briefs, at, notion.timezone);
  if (!due.length) return 0;
  const data = await loadBriefData(notion, due, at);
  for (const brief of due) {
    try {
      await postBrief(env, brief, briefMessage(brief, data, at, notion.timezone));
      console.log(`Posted the "${brief.name}" brief`);
    } catch (error) {
      console.error(`Couldn't post the "${brief.name}" brief`, error);
    }
  }
  return due.length;
}
