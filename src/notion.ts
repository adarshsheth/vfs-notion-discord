/** Everything that talks to Notion. Used by the Worker and by the setup script. */

import settings from "../bot.config.ts";
import { SetupError, UserError, parseNotionId, todayIn } from "./config.ts";
import type { Env } from "./config.ts";
import { DEFAULT_NAMES } from "./settings.ts";
import type { BotConfig, PropertyNames } from "./settings.ts";

const NOTION_VERSION = "2025-09-03";
const SCHEMA_TTL_MS = 5 * 60 * 1000;

type Json = any;
type Props = Record<string, Json>;
export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export class NotionError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(`Notion ${status} ${code}: ${message}`);
    this.status = status;
    this.code = code;
  }
}

// --- Working out which property is which -------------------------------------

/** Find a property by name (any capitalisation), else the only one of that type. */
export function findProperty(
  props: Props,
  kind: string,
  names: string[] = [],
  onlyOneOk = true,
): string | undefined {
  const ofKind = Object.keys(props).filter((name) => props[name].type === kind);
  for (const wanted of names) {
    const hit = ofKind.find((name) => name.trim().toLowerCase() === wanted.toLowerCase());
    if (hit) return hit;
  }
  return onlyOneOk && ofKind.length === 1 ? ofKind[0] : undefined;
}

export interface StatusOption {
  id: string;
  name: string;
  isDone: boolean;
  /** Notion's colour for the option, e.g. "blue" */
  color?: string;
}

export interface TasksSchema {
  sourceId: string;
  title: string;
  status: string;
  assignee: string;
  sprint: string;
  sprintsSourceId: string;
  deadline?: string;
  completedOn?: string;
  /** Optional: who created the task from Deep View's Assign tab */
  assignedBy?: string;
  program?: string;
  programOptions: string[];
  relations: Props; // name -> relation config, to find the link to the roster
  statuses: StatusOption[];
}

export interface RosterSchema {
  sourceId: string;
  title: string;
  notionUser: string;
  discordId: string;
  discordName?: string;
  linkNotes?: string;
  /** Optional checkbox: this person can assign tasks */
  lead?: string;
}

export interface SprintsSchema {
  sourceId: string;
  title?: string;
  kind: "status" | "select" | "date";
  property: string;
}

export interface Schemas {
  tasks: TasksSchema;
  roster: RosterSchema;
  sprints: SprintsSchema;
  /** The Tasks relation that points at the roster, if there is one. */
  teamMember?: string;
}

function requireAll(where: string, found: Record<string, [string | undefined, string]>): void {
  const missing = Object.entries(found)
    .filter(([, [name]]) => !name)
    .map(([label, [, kind]]) => `"${label}" (${kind})`);
  if (missing.length) throw new SetupError(`The ${where} database is missing ${missing.join(", ")}.`);
}

/** Finished statuses are the ones in Notion's "Complete" group. */
export function parseStatuses(prop: Json): StatusOption[] {
  const groups: Json[] = prop.status.groups ?? [];
  const complete = groups.find((g) => g.name.toLowerCase() === "complete") ?? groups.at(-1);
  const doneIds = new Set<string>(complete?.option_ids ?? []);
  return prop.status.options.map((o: Json) => ({
    id: o.id,
    name: o.name,
    isDone: doneIds.has(o.id) || o.name.toLowerCase() === "done",
    color: o.color,
  }));
}

export function parseTasksSchema(source: Json, names: PropertyNames["tasks"] = DEFAULT_NAMES.tasks): TasksSchema {
  const props: Props = source.properties;
  const status = findProperty(props, "status", [names.status, "Status"]);
  const assignee = findProperty(props, "people", [names.assignee, "Assignee", "Assignees"]);
  const sprint = findProperty(props, "relation", [names.sprint, "Sprint", "Sprints"], false);
  requireAll("Tasks", {
    [names.status]: [status, "a Status property"],
    [names.assignee]: [assignee, "a Person property"],
    [names.sprint]: [
      sprint,
      "a relation to the Sprints database. Turn on sprints in the database settings, then share the Sprints database with the Notion connection",
    ],
  });
  const relations: Props = {};
  for (const [name, prop] of Object.entries(props)) {
    if (prop.type === "relation") relations[name] = prop.relation;
  }
  const program = findProperty(props, "select", [names.program, "Program"], false);
  return {
    sourceId: source.id,
    title: findProperty(props, "title")!,
    status: status!,
    assignee: assignee!,
    sprint: sprint!,
    sprintsSourceId: props[sprint!].relation.data_source_id,
    deadline: findProperty(props, "date", [names.deadline, "Deadline", "Due", "Due Date"], false),
    completedOn: findProperty(props, "date", [names.completedOn, "Completed On"], false),
    assignedBy: findProperty(props, "rich_text", [names.assignedBy ?? "Assigned By", "Assigned By"], false),
    program,
    programOptions: program ? (props[program].select?.options ?? []).map((o: Json) => o.name) : [],
    relations,
    statuses: parseStatuses(props[status!]),
  };
}

export function parseRosterSchema(source: Json, names: PropertyNames["discordIds"] = DEFAULT_NAMES.discordIds): RosterSchema {
  const props: Props = source.properties;
  const notionUser = findProperty(props, "people", [names.notionUser, "Notion User"]);
  const discordId = findProperty(props, "rich_text", [names.discordId, "Discord ID"], false);
  requireAll("Discord ID", {
    [names.notionUser]: [notionUser, "a Person property"],
    [names.discordId]: [discordId, "a Text property"],
  });
  return {
    sourceId: source.id,
    title: findProperty(props, "title")!,
    notionUser: notionUser!,
    discordId: discordId!,
    discordName: findProperty(props, "rich_text", [names.discordName ?? "Discord Name", "Discord Name"], false),
    linkNotes: findProperty(props, "rich_text", [names.linkNotes ?? "Link Notes", "Link Notes"], false),
    lead: findProperty(props, "checkbox", [names.lead ?? "Lead", "Lead"], false),
  };
}

/** Prefer a status with a "Current" option (Notion's own sprints), else a date range. */
export function parseSprintsSchema(source: Json): SprintsSchema {
  const props: Props = source.properties;
  const title = findProperty(props, "title");
  for (const [name, prop] of Object.entries(props)) {
    if (prop.type === "status" || prop.type === "select") {
      if (prop[prop.type].options.some((o: Json) => o.name === "Current")) {
        return { sourceId: source.id, title, kind: prop.type, property: name };
      }
    }
  }
  const dates = findProperty(props, "date", ["Dates", "Sprint Dates", "Date"]);
  if (dates) return { sourceId: source.id, title, kind: "date", property: dates };
  throw new SetupError(
    "Can't tell which sprint is current. The Sprints database needs a status with a " +
      "\"Current\" option or a \"Dates\" date range.",
  );
}

// --- Reading values ----------------------------------------------------------

export function plainText(prop: Json): string {
  return (prop?.[prop.type] ?? []).map((part: Json) => part.plain_text).join("").trim();
}

export interface Deadline {
  /** YYYY-MM-DD, or a full ISO time when hasTime */
  value: string;
  hasTime: boolean;
}

export interface Task {
  id: string;
  name: string;
  status: string;
  program?: string;
  deadline?: Deadline;
  assigneeIds: string[];
  /** Notion's names for the assignees, where the connection can see them */
  assigneeNames: string[];
  completedOn?: string;
  /** The sprints the task is in */
  sprintIds: string[];
}

export interface Sprint {
  id: string;
  name: string;
}

export interface RosterEntry {
  pageId: string;
  name: string;
  notionUserIds: string[];
  discordId: string;
  discordName: string;
  linkNotes: string;
  /** "Lead" is ticked on their row */
  lead?: boolean;
}

export interface NewTask {
  name: string;
  program?: string;
  /** YYYY-MM-DD */
  deadline?: string;
  sprintId?: string;
  assignees: RosterEntry[];
  /** The lead's name */
  assignedBy: string;
}

export function taskUrl(id: string): string {
  return `https://www.notion.so/${id.replace(/-/g, "")}`;
}

export function isLate(task: Task, now: Date, timezone: string): boolean {
  if (!task.deadline) return false;
  if (task.deadline.hasTime) return now.getTime() > Date.parse(task.deadline.value);
  return todayIn(timezone, now) > task.deadline.value;
}

/** Days from today until the deadline's day, in the team's timezone: negative when it's past, null with no deadline. */
export function daysUntil(task: Task, now: Date, timezone: string): number | null {
  if (!task.deadline) return null;
  const { value, hasTime } = task.deadline;
  const day = hasTime ? todayIn(timezone, new Date(value)) : value.slice(0, 10);
  return Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${todayIn(timezone, now)}T00:00:00Z`)) / 86_400_000);
}

function deadlineSortKey(task: Task): number {
  if (!task.deadline) return Infinity;
  const { value, hasTime } = task.deadline;
  return Date.parse(hasTime ? value : `${value}T23:59:59Z`);
}

export function parseTask(page: Json, schema: TasksSchema): Task {
  const props = page.properties;
  const date = schema.deadline ? props[schema.deadline]?.date : null;
  const raw: string | undefined = date ? (date.end ?? date.start) : undefined;
  const people: Json[] = props[schema.assignee]?.people ?? [];
  const completed = schema.completedOn ? props[schema.completedOn]?.date?.start : undefined;
  return {
    id: page.id,
    name: plainText(props[schema.title]) || "Untitled",
    status: props[schema.status]?.status?.name ?? "No status",
    program: schema.program ? (props[schema.program]?.select?.name ?? undefined) : undefined,
    deadline: raw ? { value: raw, hasTime: raw.includes("T") } : undefined,
    assigneeIds: people.map((p) => p.id),
    assigneeNames: people.map((p) => p.name).filter(Boolean),
    completedOn: completed ? completed.slice(0, 10) : undefined,
    sprintIds: (props[schema.sprint]?.relation ?? []).map((r: Json) => r.id),
  };
}

// --- The client --------------------------------------------------------------

export class Notion {
  private token: string;
  private fetcher: Fetcher;
  private tasksDbId: string;
  private rosterDbId: string;
  readonly timezone: string;
  private names: PropertyNames;
  private cached?: { schemas: Schemas; at: number };

  constructor(
    env: Pick<Env, "NOTION_TOKEN" | "NOTION_TASKS_DB_ID" | "NOTION_ROSTER_DB_ID">,
    fetcher?: Fetcher,
    config: Pick<BotConfig, "timezone" | "notion"> = settings,
  ) {
    this.token = env.NOTION_TOKEN;
    this.tasksDbId = parseNotionId(env.NOTION_TASKS_DB_ID);
    this.rosterDbId = parseNotionId(env.NOTION_ROSTER_DB_ID);
    this.timezone = config.timezone;
    this.names = config.notion;
    // Workers need fetch called unbound
    this.fetcher = fetcher ?? ((input, init) => fetch(input, init));
  }

  async request(method: string, path: string, body?: Json): Promise<Json> {
    for (let attempt = 0; ; attempt++) {
      const response = await this.fetcher(`https://api.notion.com/v1/${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Notion-Version": NOTION_VERSION,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.status === 429 && attempt < 2) {
        const wait = Number(response.headers.get("retry-after") ?? 1) * 1000;
        await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 3000)));
        continue;
      }
      const data: Json = await response.json().catch(() => ({}));
      if (!response.ok) throw new NotionError(response.status, data.code ?? "error", data.message ?? "");
      return data;
    }
  }

  /** Re-read the databases next time, in case someone renamed a property. */
  forgetSchemas(): void {
    this.cached = undefined;
  }

  async schemas(): Promise<Schemas> {
    if (this.cached && Date.now() - this.cached.at < SCHEMA_TTL_MS) return this.cached.schemas;
    const [tasks, roster] = await Promise.all([
      this.loadDatabase(this.tasksDbId, "Tasks", (source) => parseTasksSchema(source, this.names.tasks)),
      this.loadDatabase(this.rosterDbId, "Discord ID", (source) => parseRosterSchema(source, this.names.discordIds)),
    ]);
    const sprints = parseSprintsSchema(
      await this.fetchSchema(`data_sources/${tasks.sprintsSourceId}`, "Sprints"),
    );
    const teamMember = Object.keys(tasks.relations).find(
      (name) => tasks.relations[name].data_source_id === roster.sourceId,
    );
    const schemas = { tasks, roster, sprints, teamMember };
    this.cached = { schemas, at: Date.now() };
    return schemas;
  }

  private async fetchSchema(path: string, label: string): Promise<Json> {
    try {
      return await this.request("GET", path);
    } catch (error) {
      if (error instanceof NotionError && error.status === 401) {
        throw new SetupError("Notion rejected NOTION_TOKEN. Run setup again with a fresh token.");
      }
      if (error instanceof NotionError && (error.status === 403 || error.status === 404)) {
        throw new SetupError(
          `The bot can't see the ${label} database. In the Notion Developer portal, open the ` +
            "connection's Content access tab and add it.",
        );
      }
      throw error;
    }
  }

  /** A database can hold several data sources; use the first that fits. */
  private async loadDatabase<T>(databaseId: string, label: string, parse: (source: Json) => T): Promise<T> {
    const database = await this.fetchSchema(`databases/${databaseId}`, label);
    let problem: Error = new SetupError(`The ${label} database is empty or is only a linked view.`);
    for (const entry of database.data_sources ?? []) {
      const source = await this.fetchSchema(`data_sources/${entry.id}`, label);
      try {
        return parse(source);
      } catch (error) {
        if (!(error instanceof SetupError)) throw error;
        problem = error;
      }
    }
    throw problem;
  }

  async query(sourceId: string, body: Json = {}, limit = Infinity): Promise<Json[]> {
    const pages: Json[] = [];
    let cursor: string | undefined;
    do {
      const result = await this.request("POST", `data_sources/${sourceId}/query`, {
        ...body,
        page_size: 100,
        ...(cursor ? { start_cursor: cursor } : {}),
      });
      pages.push(...result.results);
      cursor = result.has_more ? result.next_cursor : undefined;
    } while (cursor && pages.length < limit);
    return pages;
  }

  updatePage(pageId: string, properties: Json): Promise<Json> {
    return this.request("PATCH", `pages/${pageId}`, { properties });
  }

  today(now = new Date()): string {
    return todayIn(this.timezone, now);
  }

  // Roster

  private rosterEntry(page: Json, schema: RosterSchema): RosterEntry {
    const props = page.properties;
    return {
      pageId: page.id,
      name: plainText(props[schema.title]) || "Unnamed",
      notionUserIds: (props[schema.notionUser]?.people ?? []).map((p: Json) => p.id),
      discordId: plainText(props[schema.discordId]),
      discordName: schema.discordName ? plainText(props[schema.discordName]) : "",
      linkNotes: schema.linkNotes ? plainText(props[schema.linkNotes]) : "",
      lead: schema.lead ? props[schema.lead]?.checkbox === true : false,
    };
  }

  async roster(): Promise<RosterEntry[]> {
    const { roster } = await this.schemas();
    return (await this.query(roster.sourceId)).map((page) => this.rosterEntry(page, roster));
  }

  async findMember(discordId: string): Promise<RosterEntry | undefined> {
    const { roster } = await this.schemas();
    const pages = await this.query(roster.sourceId, {
      filter: { property: roster.discordId, rich_text: { equals: discordId } },
    });
    return pages[0] && this.rosterEntry(pages[0], roster);
  }

  /** Put a Discord ID on one roster row, removing it from any other row. */
  async linkMember(pageId: string, discordId: string): Promise<RosterEntry> {
    const { roster } = await this.schemas();
    const entries = await this.roster();
    const target = entries.find((entry) => entry.pageId === pageId);
    if (!target) throw new UserError("That person isn't in the roster. Pick a name from the list that pops up.");
    for (const entry of entries) {
      if (entry.discordId === discordId && entry.pageId !== pageId) {
        await this.updatePage(entry.pageId, { [roster.discordId]: { rich_text: [] } });
      }
    }
    await this.updatePage(pageId, { [roster.discordId]: { rich_text: [{ text: { content: discordId } }] } });
    return target;
  }

  /** Write a roster row's Discord columns. Columns the database doesn't have are skipped. */
  async updateRosterRow(pageId: string, values: { discordId: string; discordName: string; linkNotes: string }): Promise<void> {
    const { roster } = await this.schemas();
    const textValue = (content: string) => ({ rich_text: content ? [{ text: { content: content.slice(0, 2000) } }] : [] });
    const properties: Json = { [roster.discordId]: textValue(values.discordId) };
    if (roster.discordName) properties[roster.discordName] = textValue(values.discordName);
    if (roster.linkNotes) properties[roster.linkNotes] = textValue(values.linkNotes);
    await this.updatePage(pageId, properties);
  }

  // Tasks

  /** Add a task in the first unfinished status, and return its ID. */
  async createTask(task: NewTask): Promise<string> {
    const { tasks: schema, teamMember } = await this.schemas();
    const status = schema.statuses.find((s) => !s.isDone);
    const properties: Json = {
      [schema.title]: { title: [{ text: { content: task.name } }] },
      // Someone with two Notion accounts gets the task on the first one only
      [schema.assignee]: { people: task.assignees.map((a) => ({ id: a.notionUserIds[0] })) },
    };
    if (status) properties[schema.status] = { status: { id: status.id } };
    if (task.sprintId) properties[schema.sprint] = { relation: [{ id: task.sprintId }] };
    if (task.program && schema.program) properties[schema.program] = { select: { name: task.program } };
    if (task.deadline && schema.deadline) properties[schema.deadline] = { date: { start: task.deadline } };
    if (teamMember) properties[teamMember] = { relation: task.assignees.map((a) => ({ id: a.pageId })) };
    if (schema.assignedBy) properties[schema.assignedBy] = { rich_text: [{ text: { content: task.assignedBy } }] };
    const page = await this.request("POST", "pages", {
      parent: { type: "data_source_id", data_source_id: schema.sourceId },
      properties,
    });
    return page.id;
  }

  /** Move a page to Notion's trash, where it can be restored for 30 days. */
  async trashPage(pageId: string): Promise<void> {
    await this.request("PATCH", `pages/${pageId}`, { in_trash: true });
  }

  async currentSprints(): Promise<Sprint[]> {
    const { sprints } = await this.schemas();
    const toSprint = (page: Json): Sprint => ({
      id: page.id,
      name: (sprints.title && plainText(page.properties[sprints.title])) || "Current sprint",
    });
    if (sprints.kind !== "date") {
      const filter = { property: sprints.property, [sprints.kind]: { equals: "Current" } };
      return (await this.query(sprints.sourceId, { filter })).map(toSprint);
    }
    // Notion filters a date range by its start only, so check the end here
    const today = this.today();
    const pages = await this.query(sprints.sourceId, {
      filter: { property: sprints.property, date: { on_or_before: today } },
    });
    return pages
      .filter((page) => {
        const dates = page.properties[sprints.property].date;
        return dates && today <= (dates.end ?? dates.start).slice(0, 10);
      })
      .map(toSprint);
  }

  /** Every sprint, with names, newest first as Notion returns them by creation. */
  async allSprints(): Promise<Sprint[]> {
    const { sprints } = await this.schemas();
    const pages = await this.query(sprints.sourceId, { sorts: [{ timestamp: "created_time", direction: "descending" }] });
    return pages.map((page) => ({
      id: page.id,
      name: (sprints.title && plainText(page.properties[sprints.title])) || "Untitled sprint",
    }));
  }

  async currentSprintIds(): Promise<string[]> {
    return (await this.currentSprints()).map((sprint) => sprint.id);
  }

  /** Unfinished tasks in these sprints ("any": in any sprint or none), optionally only those assigned to these people. */
  async unfinishedTasks(sprintIds: string[] | "any", assigneeIds?: string[]): Promise<Task[]> {
    const { tasks: schema } = await this.schemas();
    if (!sprintIds.length || assigneeIds?.length === 0) return [];
    const filter = {
      and: [
        ...(assigneeIds
          ? [{ or: assigneeIds.map((id) => ({ property: schema.assignee, people: { contains: id } })) }]
          : []),
        ...(sprintIds === "any"
          ? []
          : [{ or: sprintIds.map((id) => ({ property: schema.sprint, relation: { contains: id } })) }]),
        ...schema.statuses
          .filter((s) => s.isDone)
          .map((s) => ({ property: schema.status, status: { does_not_equal: s.name } })),
      ],
    };
    const tasks = (await this.query(schema.sourceId, { filter })).map((page) => parseTask(page, schema));
    return tasks.sort((a, b) => deadlineSortKey(a) - deadlineSortKey(b) || a.name.localeCompare(b.name));
  }

  /**
   * Everyone's tasks in these programs ("any": every task, with or without a program).
   * Unfinished ones, or with `finished`, the ones completed since that date ("any": whenever).
   */
  async programTasks(programs: string[] | "any", sprintIds: string[] | "any", finished?: string): Promise<Task[]> {
    const { tasks: schema } = await this.schemas();
    if (!sprintIds.length || !programs.length || (programs !== "any" && !schema.program)) return [];
    const done = schema.statuses.filter((s) => s.isDone);
    if (finished && (!done.length || (finished !== "any" && !schema.completedOn))) return [];
    const and: Json[] = [];
    if (programs !== "any") and.push({ or: programs.map((name) => ({ property: schema.program, select: { equals: name } })) });
    if (sprintIds !== "any") and.push({ or: sprintIds.map((id) => ({ property: schema.sprint, relation: { contains: id } })) });
    if (finished) {
      and.push({ or: done.map((s) => ({ property: schema.status, status: { equals: s.name } })) });
      if (finished !== "any") and.push({ property: schema.completedOn, date: { on_or_after: finished } });
    } else {
      and.push(...done.map((s) => ({ property: schema.status, status: { does_not_equal: s.name } })));
    }
    return (await this.query(schema.sourceId, { filter: { and } })).map((page) => parseTask(page, schema));
  }

  /** The member's unfinished tasks this sprint, or null if no sprint is running. */
  async openTasks(member: RosterEntry): Promise<Task[] | null> {
    const sprintIds = await this.currentSprintIds();
    if (!sprintIds.length) return null;
    return this.unfinishedTasks(sprintIds, member.notionUserIds);
  }

  /** Tasks with a Completed On date on or after this YYYY-MM-DD date, in any sprint. */
  async finishedSince(date: string): Promise<Task[] | undefined> {
    const { tasks: schema } = await this.schemas();
    if (!schema.completedOn) return undefined;
    const pages = await this.query(schema.sourceId, {
      filter: { property: schema.completedOn, date: { on_or_after: date } },
      sorts: [{ property: schema.completedOn, direction: "descending" }],
    });
    return pages.map((page) => parseTask(page, schema));
  }

  /** Change a task's status, but only if it's assigned to this member. */
  async setStatus(taskId: string, statusId: string, member: RosterEntry): Promise<StatusOption> {
    const { tasks: schema } = await this.schemas();
    const option = schema.statuses.find((s) => s.id === statusId);
    if (!option) throw new UserError("That status no longer exists in Notion. Click Refresh.");
    const page = await this.request("GET", `pages/${taskId}`);
    const assignees: string[] = (page.properties[schema.assignee]?.people ?? []).map((p: Json) => p.id);
    if (!assignees.some((id) => member.notionUserIds.includes(id))) {
      throw new UserError("That task isn't assigned to you anymore. Click Refresh.");
    }
    const properties: Json = { [schema.status]: { status: { id: option.id } } };
    if (schema.completedOn) {
      properties[schema.completedOn] = { date: option.isDone ? { start: this.today() } : null };
    }
    await this.updatePage(taskId, properties);
    return option;
  }
}
