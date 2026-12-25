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
import { boardTask, statusLists } from "./deep.ts";
import type { BoardTask, Scope } from "./deep.ts";
import { allStatuses, parseTask, sprintNames } from "./notion.ts";
import type { Notion, RosterEntry, Task } from "./notion.ts";
import { statusIn } from "./statuses.ts";

/** Tasks per request, to stay inside Cloudflare's 50 requests a run. The page sends more in turns. */
export const MAX_EDITS = 10;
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

/** Leads change tasks in their own programs. */
const canChange = (access: Access, task: Task) => (task.program ? access.programs.includes(task.program) : access.all);
/** They also see the ones their programs support. */
const canSee = (access: Access, task: Task) =>
  canChange(access, task) || task.supporting.some((name) => access.programs.includes(name));

export interface ProgramTask extends BoardTask {
  /** Whoever is responsible. id is their Discord ID database row, or null if they aren't in it */
  people: { id: string | null; name: string }[];
  helpers: { id: string | null; name: string }[];
  /** Other programs that see this task */
  supports: string[];
  /** It's another program's task, so this lead can only look */
  viewOnly: boolean;
  sprintIds: string[];
  done: boolean;
}

export async function programBoard(notion: Notion, env: Env, lead: Lead, scope: Scope, finished: boolean) {
  const schemas = await notion.schemas();
  const access = programAccess(lead, schemas.programs);
  const [options, roster] = await Promise.all([assignOptions(notion, env, lead.roles), notion.roster()]);
  const current = options.sprints.filter((s) => s.current);
  const wantedSprints = scope === "all" ? ("any" as const) : current;
  const now = new Date();
  const today = notion.today(now);
  const wanted = access.all ? "any" : access.programs;
  const [open, done] = await Promise.all([
    notion.programTasks(wanted, wantedSprints),
    finished ? notion.programTasks(wanted, wantedSprints, scope === "all" ? addDays(today, -FINISHED_DAYS) : "any") : [],
  ]);

  const byUser = new Map(roster.flatMap((entry) => entry.notionUserIds.map((id): [string, RosterEntry] => [id, entry])));
  const finishedNames = new Map(
    schemas.boards.map((b) => [b.key, new Set(b.tasks.statuses.filter((s) => s.isDone).map((s) => s.name))]),
  );
  const toProgramTask = (task: Task): ProgramTask => {
    const named = (ids: string[], names: string[] = []) => {
      const people = new Map<string, ProgramTask["people"][number]>();
      ids.forEach((userId, i) => {
        const entry = byUser.get(userId);
        // Names only line up with IDs when Notion gave us all of them
        const notionName = names.length === ids.length ? names[i] : undefined;
        people.set(entry?.pageId ?? userId, { id: entry?.pageId ?? null, name: entry?.name ?? notionName ?? "Unknown person" });
      });
      return [...people.values()];
    };
    const done = !!finishedNames.get(task.board)?.has(task.status);
    const base = boardTask(task, now, notion.timezone);
    const sprint = options.sprints.find((s) => task.sprintIds.includes(s.id)); // Current ones are listed first
    return {
      ...base,
      late: base.late && !done,
      sprint: sprint?.name ?? null,
      current: !!sprint?.current,
      people: named(task.assigneeIds, task.assigneeNames),
      helpers: named(task.contributorIds),
      supports: task.supporting,
      viewOnly: !canChange(access, task),
      sprintIds: task.sprintIds,
      done,
    };
  };
  const own = options.programs.filter((p) => access.programs.includes(p.name));
  const ownBoards = new Set(own.map((p) => p.board));
  return {
    programs: access.programs,
    /** Where each of them keeps its tasks, its teams and subteams, and what it calls whoever is responsible */
    details: own.map(({ name, board, teams, subteams, owner }) => ({ name, board, teams, subteams, owner })),
    all: access.all,
    scope,
    sprint: sprintNames(current.filter((s) => access.all || ownBoards.has(s.board))),
    sprints: options.sprints,
    people: options.people,
    statuses: statusLists(schemas),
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
  const schemas = await notion.schemas();
  const access = programAccess(lead, schemas.programs);
  const everyStatus = allStatuses(schemas);

  const { statusId, deadline, sprintId } = change;
  if (statusId !== undefined && !everyStatus.flat().some((s) => s.id === statusId)) {
    throw new UserError("That status no longer exists in Notion. Press Refresh.");
  }
  if (deadline !== undefined && deadline !== null && !(typeof deadline === "string" && isDate(deadline))) {
    throw new UserError("That deadline isn't a real date.");
  }
  const sprint = typeof sprintId === "string" ? (await notion.allSprints()).find((s) => s.id === sprintId) : undefined;
  if (sprintId !== undefined && sprintId !== null && !sprint) throw new UserError("That sprint isn't in Notion any more. Press Refresh.");

  let owner: RosterEntry | null | undefined;
  let helpers: RosterEntry[] | undefined;
  let known = new Set<string>();
  if (change.owner !== undefined || change.helpers !== undefined) {
    const roster = (await notion.roster()).filter((entry) => entry.notionUserIds.length);
    known = new Set(roster.flatMap((entry) => entry.notionUserIds));
    const find = (id: unknown) => {
      const entry = roster.find((r) => r.pageId === id);
      if (!entry) throw new UserError("Someone you picked isn't in the Discord ID database any more. Press Refresh.");
      return entry;
    };
    if (change.owner !== undefined) owner = change.owner === null ? null : find(change.owner);
    if (change.helpers !== undefined) {
      const ids = [...new Set(Array.isArray(change.helpers) ? change.helpers : [])];
      if (ids.length > MAX_PEOPLE) throw new UserError(`Share a task between at most ${MAX_PEOPLE} people.`);
      helpers = ids.map(find);
    }
  }
  if (statusId === undefined && deadline === undefined && sprintId === undefined && owner === undefined && !helpers) {
    throw new UserError("Pick something to change.");
  }

  const result: EditResult = { changed: [], problems: [], before: [] };
  const editOne = async (taskId: string) => {
    try {
      const { page, board } = await notion.taskPage(taskId);
      const { tasks: schema, teamMember } = board;
      const task = parseTask(page, board);
      if (!canChange(access, task)) throw new UserError(`"${task.name}" isn't in one of your programs.`);
      const status = statusId === undefined ? undefined : statusIn(schema.statuses, statusId as string, everyStatus);
      if (statusId !== undefined && !status) {
        const name = everyStatus.flat().find((s) => s.id === statusId)!.name;
        throw new UserError(`"${task.name}" can't be ${name}: ${task.program ?? "its database"} doesn't use that status.`);
      }
      if (sprint && sprint.board !== board.key) throw new UserError(`"${sprint.name}" isn't a sprint for "${task.name}". Pick another.`);
      if (deadline !== undefined && !schema.deadline) throw new UserError("The Tasks database has no Deadline column.");
      if (helpers && !schema.contributors) throw new UserError("The Tasks database has no Contributors column.");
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
      // Someone with two Notion accounts keeps the one already on the task
      const account = (entry: RosterEntry, has: string[]) => entry.notionUserIds.find((id) => has.includes(id)) ?? entry.notionUserIds[0];
      const asPeople = (ids: string[]) => ({ people: ids.map((id) => ({ id })) });
      const oldHelpers: string[] = schema.contributors ? (old[schema.contributors]?.people ?? []).map((p: any) => p.id) : [];
      let nextHelpers = helpers && [
        // Keep anyone who isn't in the Discord ID database: the page can't show them as a choice
        ...oldHelpers.filter((id) => !known.has(id)),
        ...helpers.map((entry) => account(entry, oldHelpers)),
      ];
      if (owner !== undefined) {
        // One person is responsible, so the new one replaces whoever was
        next[schema.assignee] = asPeople(owner ? [account(owner, task.assigneeIds)] : []);
        before[schema.assignee] = asPeople(task.assigneeIds);
        if (teamMember) {
          next[teamMember] = { relation: owner ? [{ id: owner.pageId }] : [] };
          before[teamMember] = relation(teamMember);
        }
        // They can't also be helping
        const now = nextHelpers ?? oldHelpers;
        if (owner && now.some((id) => owner.notionUserIds.includes(id))) nextHelpers = now.filter((id) => !owner.notionUserIds.includes(id));
      }
      if (nextHelpers) {
        next[schema.contributors!] = asPeople(nextHelpers);
        before[schema.contributors!] = asPeople(oldHelpers);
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
