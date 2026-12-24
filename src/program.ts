/**
 * The Program tab in Deep View, where leads see and change everyone's tasks in their programs.
 *
 * A lead's programs come from their Discord roles (see programsOf), and roles in
 * leads.allPrograms see every program. That's checked here for every task they change.
 */

import settings from "../bot.config.ts";
import { assignOptions, isDate, MAX_PEOPLE, programsOf, roleMatches } from "./assign.ts";
import type { Lead } from "./assign.ts";
import { addDays } from "./brief.ts";
import { UserError } from "./config.ts";
import type { Env } from "./config.ts";
import { boardTask, doneStatus } from "./deep.ts";
import type { BoardTask, Scope } from "./deep.ts";
import { parseTask } from "./notion.ts";
import type { Notion, RosterEntry, Task } from "./notion.ts";

/** Tasks per request, to stay inside Cloudflare's 50 requests a run. The page sends more in turns. */
export const MAX_EDITS = 15;
/** How far back finished tasks go when looking at every sprint */
const FINISHED_DAYS = 30;

export interface Access {
  programs: string[];
  /** Every program, and tasks with no program too */
  all: boolean;
}

export function programAccess(lead: Lead, programs: string[], leads = settings.leads): Access {
  if (!lead.isLead) return { programs: [], all: false };
  if (lead.roles.some((role) => roleMatches(role, leads?.allPrograms ?? []))) return { programs, all: true };
  return { programs: programsOf(lead.roles, programs, leads?.programRoles), all: false };
}

const canSee = (access: Access, task: Task) => (task.program ? access.programs.includes(task.program) : access.all);

export interface ProgramTask extends BoardTask {
  /** id is their Discord ID database row, or null if they aren't in it */
  people: { id: string | null; name: string }[];
  sprintIds: string[];
  done: boolean;
}

export async function programBoard(notion: Notion, env: Env, lead: Lead, scope: Scope, finished: boolean) {
  const schemas = await notion.schemas();
  const access = programAccess(lead, schemas.tasks.programOptions);
  const [options, roster] = await Promise.all([assignOptions(notion, env, lead.roles), notion.roster()]);
  const current = options.sprints.filter((s) => s.current);
  const currentIds = new Set(current.map((s) => s.id));
  const sprintIds = scope === "all" ? ("any" as const) : [...currentIds];
  const now = new Date();
  const today = notion.today(now);
  const wanted = access.all ? "any" : access.programs;
  const [open, done] = await Promise.all([
    notion.programTasks(wanted, sprintIds),
    finished ? notion.programTasks(wanted, sprintIds, scope === "all" ? addDays(today, -FINISHED_DAYS) : "any") : [],
  ]);

  const byUser = new Map(roster.flatMap((entry) => entry.notionUserIds.map((id): [string, RosterEntry] => [id, entry])));
  const finishedNames = new Set(schemas.tasks.statuses.filter((s) => s.isDone).map((s) => s.name));
  const toProgramTask = (task: Task): ProgramTask => {
    const people = new Map<string, ProgramTask["people"][number]>();
    task.assigneeIds.forEach((userId, i) => {
      const entry = byUser.get(userId);
      // Names only line up with IDs when Notion gave us all of them
      const notionName = task.assigneeNames.length === task.assigneeIds.length ? task.assigneeNames[i] : undefined;
      people.set(entry?.pageId ?? userId, { id: entry?.pageId ?? null, name: entry?.name ?? notionName ?? "Unknown person" });
    });
    const done = finishedNames.has(task.status);
    const base = boardTask(task, now, notion.timezone);
    const sprint = options.sprints.find((s) => s.current && task.sprintIds.includes(s.id)) ?? options.sprints.find((s) => task.sprintIds.includes(s.id));
    return {
      ...base,
      late: base.late && !done,
      sprint: sprint?.name ?? null,
      current: task.sprintIds.some((id) => currentIds.has(id)),
      people: [...people.values()],
      sprintIds: task.sprintIds,
      done,
    };
  };
  return {
    programs: access.programs,
    all: access.all,
    scope,
    sprint: current.map((s) => s.name).join(" & ") || null,
    sprints: options.sprints,
    people: options.people,
    statuses: schemas.tasks.statuses,
    doneStatusId: doneStatus(schemas.tasks.statuses)?.id ?? null,
    tasks: [...open, ...done].filter((task) => canSee(access, task)).map(toProgramTask),
    today,
  };
}

export interface EditResult {
  changed: string[];
  problems: string[];
  /** What each task's columns held before, to put back on undo */
  before: [taskId: string, properties: Record<string, any>][];
}

/** Change the status, people, deadline or sprint of tasks in the lead's programs. */
export async function editTasks(notion: Notion, lead: Lead, taskIds: string[], input: unknown): Promise<EditResult> {
  const change = (input ?? {}) as Record<string, unknown>;
  const { tasks: schema, teamMember } = await notion.schemas();
  const access = programAccess(lead, schema.programOptions);

  const status = change.statusId === undefined ? undefined : schema.statuses.find((s) => s.id === change.statusId);
  if (change.statusId !== undefined && !status) throw new UserError("That status no longer exists in Notion. Press Refresh.");

  const { deadline, sprintId } = change;
  if (deadline !== undefined) {
    if (!schema.deadline) throw new UserError("The Tasks database has no Deadline column.");
    if (deadline !== null && !(typeof deadline === "string" && isDate(deadline))) throw new UserError("That deadline isn't a real date.");
  }
  if (sprintId !== undefined && sprintId !== null && !(await notion.allSprints()).some((s) => s.id === sprintId)) {
    throw new UserError("That sprint isn't in Notion any more. Press Refresh.");
  }

  let people: RosterEntry[] | undefined;
  let known = new Set<string>();
  if (change.people !== undefined) {
    const ids = [...new Set(Array.isArray(change.people) ? change.people : [])];
    if (ids.length > MAX_PEOPLE) throw new UserError(`Share a task between at most ${MAX_PEOPLE} people.`);
    const roster = (await notion.roster()).filter((entry) => entry.notionUserIds.length);
    known = new Set(roster.flatMap((entry) => entry.notionUserIds));
    people = ids.map((id) => {
      const entry = roster.find((r) => r.pageId === id);
      if (!entry) throw new UserError("Someone you picked isn't in the Discord ID database any more. Press Refresh.");
      return entry;
    });
  }
  if (!status && deadline === undefined && sprintId === undefined && !people) throw new UserError("Pick something to change.");

  const result: EditResult = { changed: [], problems: [], before: [] };
  const editOne = async (taskId: string) => {
    try {
      const page = await notion.request("GET", `pages/${encodeURIComponent(taskId)}`);
      // The connection can read other databases too, so make sure this really is a task
      if (page?.parent?.data_source_id !== schema.sourceId) throw new UserError("That task isn't in Notion any more. Press Refresh.");
      const task = parseTask(page, schema);
      if (!canSee(access, task)) throw new UserError(`"${task.name}" isn't in one of your programs.`);
      const old = page.properties;
      const next: Record<string, any> = {};
      const before: Record<string, any> = {};
      const relation = (name: string) => ({ relation: (old[name]?.relation ?? []).map((r: any) => ({ id: r.id })) });

      if (status) {
        next[schema.status] = { status: { id: status.id } };
        const was = schema.statuses.find((s) => s.name === task.status);
        before[schema.status] = { status: was ? { id: was.id } : null };
        // Moving between two finished statuses keeps the day it was finished
        if (schema.completedOn && !(status.isDone && task.completedOn)) {
          next[schema.completedOn] = { date: status.isDone ? { start: notion.today() } : null };
          before[schema.completedOn] = { date: old[schema.completedOn]?.date ?? null };
        }
      }
      if (deadline !== undefined) {
        next[schema.deadline!] = { date: deadline === null ? null : { start: deadline } };
        before[schema.deadline!] = { date: old[schema.deadline!]?.date ?? null };
      }
      if (sprintId !== undefined) {
        next[schema.sprint] = { relation: sprintId === null ? [] : [{ id: sprintId }] };
        before[schema.sprint] = relation(schema.sprint);
      }
      if (people) {
        next[schema.assignee] = {
          people: [
            // Keep anyone who isn't in the Discord ID database: the page can't show them as a choice
            ...task.assigneeIds.filter((id) => !known.has(id)),
            // Someone with two Notion accounts keeps the one already on the task
            ...people.map((p) => p.notionUserIds.find((id) => task.assigneeIds.includes(id)) ?? p.notionUserIds[0]),
          ].map((id) => ({ id })),
        };
        before[schema.assignee] = { people: task.assigneeIds.map((id) => ({ id })) };
        if (teamMember) {
          next[teamMember] = { relation: people.map((p) => ({ id: p.pageId })) };
          before[teamMember] = relation(teamMember);
        }
      }
      await notion.updatePage(taskId, next);
      result.changed.push(taskId);
      result.before.push([taskId, before]);
    } catch (error) {
      if (!(error instanceof UserError)) console.error("Couldn't change a task", error);
      result.problems.push(error instanceof UserError ? error.message : "Notion didn't accept a change. Try again.");
    }
  };
  // A few at once: Notion takes about 3 requests a second
  for (let i = 0; i < taskIds.length; i += 3) await Promise.all(taskIds.slice(i, i + 3).map(editOne));
  return result;
}
