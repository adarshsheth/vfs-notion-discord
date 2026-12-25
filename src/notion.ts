/** Everything that talks to Notion. Used by the Worker and by the setup script. */

import settings from "../bot.config.ts";
import { SetupError, UserError, parseNotionId, todayIn } from "./config.ts";
import type { Env } from "./config.ts";
import { DEFAULT_NAMES } from "./settings.ts";
import type { BotConfig, PropertyNames } from "./settings.ts";
import { statusIn } from "./statuses.ts";
import type { StatusOption } from "./statuses.ts";

export type { StatusOption } from "./statuses.ts";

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

export interface TasksSchema {
  sourceId: string;
  title: string;
  status: string;
  /** The person responsible: the column called RE, RO or Assignee */
  assignee: string;
  /** Optional: people helping, who see the task but can't finish it */
  contributors?: string;
  /** Optional: other programs whose leads should see the task */
  supporting?: string;
  supportingOptions: string[];
  /** Optional: a team inside the program, like SUAS in VFD */
  team?: string;
  teamOptions: string[];
  /** Optional: who does the work, like Structures. A Select or a Multi-select. */
  subteam?: string;
  subteamOptions: string[];
  subteamIsMulti: boolean;
  /** Optional formulas: "1 of 2", and the main task's name */
  subtasksDone?: string;
  partOf?: string;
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
  /** A date range: the sprint that includes today is the current one */
  dates?: string;
  /** Used when no sprint's dates include today: the one marked "Current" */
  status?: { kind: "status" | "select"; property: string };
}

/** A Tasks database and the sprints it uses. */
export interface Board {
  /** MAIN, or the program's name */
  key: string;
  /** Every task here is in this program. The main database has a Program column instead. */
  program?: string;
  tasks: TasksSchema;
  sprints: SprintsSchema;
  /** The Tasks relation that points at the roster, if there is one. */
  teamMember?: string;
}

export const MAIN = "main";

export interface Schemas {
  /** The main database first, then the ones for a single program */
  boards: Board[];
  roster: RosterSchema;
  /** Every program, wherever its tasks are */
  programs: string[];
  /** Databases in bot.config.ts that can't be used yet, and why */
  unusable: { program: string; reason: string }[];
}

/** Where a program's tasks live. No program means the main database. */
export function boardFor(schemas: Schemas, program: string | undefined): Board {
  return schemas.boards.find((b) => b.program !== undefined && b.program === program) ?? schemas.boards[0];
}

export const allStatuses = (schemas: Schemas): StatusOption[][] => schemas.boards.map((b) => b.tasks.statuses);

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
  const assignee = findProperty(props, "people", [names.assignee, "RE", "RO", "Assignee", "Assignees"]);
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
  const optional = (kind: string, name: string | undefined, usual: string) => findProperty(props, kind, [name ?? usual, usual], false);
  const supporting = optional("multi_select", names.supporting, "Supporting");
  const team = optional("select", names.team, "Team");
  const subteam = optional("multi_select", names.subteam, "Subteam") ?? optional("select", names.subteam, "Subteam");
  const options = (name: string | undefined): string[] =>
    name ? (props[name][props[name].type]?.options ?? []).map((o: Json) => o.name) : [];
  return {
    sourceId: source.id,
    title: findProperty(props, "title")!,
    status: status!,
    assignee: assignee!,
    contributors: optional("people", names.contributors, "Contributors"),
    supporting,
    supportingOptions: options(supporting),
    team,
    teamOptions: options(team),
    subteam,
    subteamOptions: options(subteam),
    subteamIsMulti: !!subteam && props[subteam].type === "multi_select",
    subtasksDone: optional("formula", names.subtasksDone, "Subtasks Done"),
    partOf: optional("formula", names.partOf, "Part Of"),
    sprint: sprint!,
    sprintsSourceId: props[sprint!].relation.data_source_id,
    deadline: findProperty(props, "date", [names.deadline, "Deadline", "Due", "Due Date"], false),
    completedOn: findProperty(props, "date", [names.completedOn, "Completed On"], false),
    assignedBy: findProperty(props, "rich_text", [names.assignedBy ?? "Assigned By", "Assigned By"], false),
    program,
    programOptions: options(program),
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

/** A date range says which sprint is current by itself. A status with a "Current" option works too. */
export function parseSprintsSchema(source: Json): SprintsSchema {
  const props: Props = source.properties;
  const dates = findProperty(props, "date", ["Dates", "Sprint Dates", "Date"]);
  let status: SprintsSchema["status"];
  for (const [name, prop] of Object.entries(props)) {
    if ((prop.type === "status" || prop.type === "select") && prop[prop.type].options.some((o: Json) => o.name === "Current")) {
      status = { kind: prop.type, property: name };
      break;
    }
  }
  if (dates || status) return { sourceId: source.id, title: findProperty(props, "title"), dates, status };
  throw new SetupError(
    "Can't tell which sprint is current. The Sprints database needs a \"Dates\" date range, or a status with a " +
      "\"Current\" option.",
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
  /** People helping, not counting anyone responsible for it */
  contributorIds: string[];
  /** Other programs whose leads should see it */
  supporting: string[];
  /** The team inside the program, like SUAS */
  team?: string;
  /** Like Structures. Usually one. */
  subteams: string[];
  /** How many subtasks are finished, like "1 of 2" */
  subtasks?: string;
  /** The main task's name, if this is a subtask */
  partOf?: string;
  /** Which database it's in: a Board's key */
  board: string;
  completedOn?: string;
  /** The sprints the task is in */
  sprintIds: string[];
}

export interface Sprint {
  id: string;
  name: string;
  /** Which database it's for: a Board's key. Two can both have a "Sprint 1". */
  board: string;
  current: boolean;
}

/** The names of these sprints, once each, or null if there are none. */
export const sprintNames = (sprints: Sprint[]): string | null => [...new Set(sprints.map((s) => s.name))].join(" & ") || null;

/** The sprints of the databases these tasks are in, so nobody sees another program's sprint. With no tasks, the main ones. */
export function sprintsOf(sprints: Sprint[], tasks: Task[]): Sprint[] {
  const boards = new Set(tasks.map((t) => t.board));
  const theirs = sprints.filter((s) => boards.has(s.board));
  if (theirs.length) return theirs;
  const main = sprints.filter((s) => s.board === MAIN);
  return main.length ? main : sprints;
}

/** Whether they're only helping: someone else is responsible for it. */
export const isHelping = (task: Task, member: RosterEntry): boolean =>
  !task.assigneeIds.some((id) => member.notionUserIds.includes(id));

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
  team?: string;
  subteam?: string;
  /** YYYY-MM-DD */
  deadline?: string;
  sprintId?: string;
  /** Whoever is responsible comes first; the rest are contributors */
  people: RosterEntry[];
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

export function parseTask(page: Json, board: Board): Task {
  const schema = board.tasks;
  const props = page.properties;
  const date = schema.deadline ? props[schema.deadline]?.date : null;
  const raw: string | undefined = date ? (date.end ?? date.start) : undefined;
  const people: Json[] = props[schema.assignee]?.people ?? [];
  const owners = new Set(people.map((p) => p.id));
  const formula = (name: string | undefined): string | undefined => (name && props[name]?.formula?.string) || undefined;
  const completed = schema.completedOn ? props[schema.completedOn]?.date?.start : undefined;
  return {
    id: page.id,
    name: plainText(props[schema.title]) || "Untitled",
    status: props[schema.status]?.status?.name ?? "No status",
    program: board.program ?? (schema.program ? (props[schema.program]?.select?.name ?? undefined) : undefined),
    deadline: raw ? { value: raw, hasTime: raw.includes("T") } : undefined,
    assigneeIds: people.map((p) => p.id),
    assigneeNames: people.map((p) => p.name).filter(Boolean),
    contributorIds: (schema.contributors ? (props[schema.contributors]?.people ?? []) : [])
      .map((p: Json) => p.id)
      .filter((id: string) => !owners.has(id)),
    supporting: (schema.supporting ? (props[schema.supporting]?.multi_select ?? []) : []).map((o: Json) => o.name),
    team: schema.team ? (props[schema.team]?.select?.name ?? undefined) : undefined,
    subteams: (schema.subteam ? [props[schema.subteam]?.multi_select ?? props[schema.subteam]?.select ?? []].flat() : []).map((o: Json) => o.name),
    subtasks: formula(schema.subtasksDone),
    partOf: formula(schema.partOf),
    board: board.key,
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
  private extra: { program: string; database: string }[];
  private cached?: { schemas: Schemas; at: number };

  constructor(
    env: Pick<Env, "NOTION_TOKEN" | "NOTION_TASKS_DB_ID" | "NOTION_ROSTER_DB_ID">,
    fetcher?: Fetcher,
    config: Pick<BotConfig, "timezone" | "notion" | "programDatabases"> = settings,
  ) {
    this.token = env.NOTION_TOKEN;
    this.tasksDbId = parseNotionId(env.NOTION_TASKS_DB_ID);
    this.rosterDbId = parseNotionId(env.NOTION_ROSTER_DB_ID);
    this.timezone = config.timezone;
    this.names = config.notion;
    this.extra = config.programDatabases ?? [];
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
    const [main, roster, extra] = await Promise.all([
      this.loadBoard(this.tasksDbId, "Tasks"),
      this.loadDatabase(this.rosterDbId, "Discord ID", (source) => parseRosterSchema(source, this.names.discordIds)),
      Promise.all(
        this.extra.map(async ({ program, database }) => {
          try {
            return { program, board: await this.loadBoard(parseNotionId(database), `${program} Tasks`) };
          } catch (error) {
            // One program's database must never stop the bot for everyone else
            if (!(error instanceof SetupError)) throw error;
            return { program, reason: error.message };
          }
        }),
      ),
    ]);
    const boards: Board[] = [
      { key: MAIN, ...main },
      ...extra.flatMap(({ program, board }) => (board ? [{ key: program, program, ...board }] : [])),
    ];
    for (const board of boards) {
      board.teamMember = Object.keys(board.tasks.relations).find(
        (name) => board.tasks.relations[name].data_source_id === roster.sourceId,
      );
    }
    const schemas: Schemas = {
      boards,
      roster,
      programs: [...new Set([...main.tasks.programOptions, ...boards.flatMap((b) => b.program ?? [])])],
      unusable: extra.flatMap(({ program, reason }) => (reason ? [{ program, reason }] : [])),
    };
    this.cached = { schemas, at: Date.now() };
    return schemas;
  }

  /** A Tasks database, and the Sprints database it's connected to. */
  private async loadBoard(databaseId: string, label: string): Promise<{ tasks: TasksSchema; sprints: SprintsSchema }> {
    const tasks = await this.loadDatabase(databaseId, label, (source) => parseTasksSchema(source, this.names.tasks));
    const sprints = parseSprintsSchema(
      await this.fetchSchema(`data_sources/${tasks.sprintsSourceId}`, label.replace("Tasks", "Sprints").trim()),
    );
    return { tasks, sprints };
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
    const { tasks: schema, teamMember } = boardFor(await this.schemas(), task.program);
    const status = schema.statuses.find((s) => !s.isDone);
    // Without a Contributors column, everyone shares the one there is
    const owners = schema.contributors ? task.people.slice(0, 1) : task.people;
    const helpers = task.people.slice(owners.length);
    // Someone with two Notion accounts gets the task on the first one only
    const people = (some: RosterEntry[]) => ({ people: some.map((p) => ({ id: p.notionUserIds[0] })) });
    const properties: Json = {
      [schema.title]: { title: [{ text: { content: task.name } }] },
      [schema.assignee]: people(owners),
    };
    if (helpers.length) properties[schema.contributors!] = people(helpers);
    if (task.team && schema.team) properties[schema.team] = { select: { name: task.team } };
    if (task.subteam && schema.subteam) {
      const option = { name: task.subteam };
      properties[schema.subteam] = schema.subteamIsMulti ? { multi_select: [option] } : { select: option };
    }
    if (status) properties[schema.status] = { status: { id: status.id } };
    if (task.sprintId) properties[schema.sprint] = { relation: [{ id: task.sprintId }] };
    if (task.program && schema.program) properties[schema.program] = { select: { name: task.program } };
    if (task.deadline && schema.deadline) properties[schema.deadline] = { date: { start: task.deadline } };
    if (teamMember) properties[teamMember] = { relation: owners.map((a) => ({ id: a.pageId })) };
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

  /** Every sprint of every database: current ones first, then what's coming up, then the past, latest first. */
  async allSprints(): Promise<Sprint[]> {
    const { boards } = await this.schemas();
    const today = this.today();
    const lists = await Promise.all(
      boards.map(async ({ key, sprints }) => {
        const pages = await this.query(sprints.sourceId, { sorts: [{ timestamp: "created_time", direction: "descending" }] });
        const rows = pages.map((page) => {
          const dates = sprints.dates ? page.properties[sprints.dates]?.date : null;
          const start: string = dates?.start?.slice(0, 10) ?? "";
          const end: string = (dates?.end ?? dates?.start)?.slice(0, 10) ?? "";
          return {
            id: page.id,
            name: (sprints.title && plainText(page.properties[sprints.title])) || "Untitled sprint",
            board: key,
            start,
            now: !!start && start <= today && today <= end,
            marked: !!sprints.status && page.properties[sprints.status.property]?.[sprints.status.kind]?.name === "Current",
          };
        });
        const byDate = rows.some((row) => row.now);
        const order = (row: (typeof rows)[number]) => ((byDate ? row.now : row.marked) ? 0 : row.start > today ? 1 : 2);
        return rows
          .sort((a, b) => order(a) - order(b) || (order(a) === 1 ? a.start.localeCompare(b.start) : b.start.localeCompare(a.start)))
          .map((row): Sprint => ({ id: row.id, name: row.name, board: key, current: order(row) === 0 }));
      }),
    );
    return lists.flat();
  }

  async currentSprints(): Promise<Sprint[]> {
    return (await this.allSprints()).filter((sprint) => sprint.current);
  }

  /** Ask every database for tasks, and put the answers together. `where` can skip one by returning undefined. */
  private async fromBoards(where: (board: Board) => Json[] | undefined, extra: Json = {}): Promise<Task[]> {
    const { boards } = await this.schemas();
    const lists = await Promise.all(
      boards.map(async (board) => {
        const and = where(board);
        if (!and) return [];
        const pages = await this.query(board.tasks.sourceId, { ...(and.length ? { filter: { and } } : {}), ...extra });
        return pages.map((page) => parseTask(page, board));
      }),
    );
    return lists.flat();
  }

  /** The filter for tasks in these sprints, or undefined if none of them are this database's. */
  private inSprints(board: Board, sprints: Sprint[] | "any"): Json[] | undefined {
    if (sprints === "any") return [];
    const own = sprints.filter((s) => s.board === board.key);
    return own.length ? [{ or: own.map((s) => ({ property: board.tasks.sprint, relation: { contains: s.id } })) }] : undefined;
  }

  /** Unfinished tasks in these sprints ("any": in any sprint or none), optionally only those these people are on. */
  async unfinishedTasks(sprints: Sprint[] | "any", peopleIds?: string[]): Promise<Task[]> {
    if (peopleIds?.length === 0) return [];
    const tasks = await this.fromBoards((board) => {
      const schema = board.tasks;
      const inSprints = this.inSprints(board, sprints);
      const columns = [schema.assignee, ...(schema.contributors ? [schema.contributors] : [])];
      return (
        inSprints && [
          ...(peopleIds
            ? [{ or: columns.flatMap((property) => peopleIds.map((id) => ({ property, people: { contains: id } }))) }]
            : []),
          ...inSprints,
          ...schema.statuses.filter((s) => s.isDone).map((s) => ({ property: schema.status, status: { does_not_equal: s.name } })),
        ]
      );
    });
    return tasks.sort((a, b) => {
      const [x, y] = [deadlineSortKey(a), deadlineSortKey(b)];
      return (x === y ? 0 : x - y) || a.name.localeCompare(b.name);
    });
  }

  /**
   * Everyone's tasks in these programs, and the ones these programs support ("any": every task, with or
   * without a program). Unfinished ones, or with `finished`, the ones completed since that date ("any": whenever).
   */
  async programTasks(programs: string[] | "any", sprints: Sprint[] | "any", finished?: string): Promise<Task[]> {
    return this.fromBoards((board) => {
      const schema = board.tasks;
      const and = this.inSprints(board, sprints);
      const done = schema.statuses.filter((s) => s.isDone);
      if (!and || (finished && (!done.length || (finished !== "any" && !schema.completedOn)))) return undefined;
      if (programs !== "any" && !(board.program && programs.includes(board.program))) {
        // Only options Notion knows, since it refuses a filter with any other
        const or = [
          ...schema.programOptions
            .filter((name) => programs.includes(name))
            .map((name) => ({ property: schema.program, select: { equals: name } })),
          ...schema.supportingOptions
            .filter((name) => programs.includes(name))
            .map((name) => ({ property: schema.supporting, multi_select: { contains: name } })),
        ];
        if (!or.length) return undefined;
        and.push({ or });
      }
      if (finished) {
        and.push({ or: done.map((s) => ({ property: schema.status, status: { equals: s.name } })) });
        if (finished !== "any") and.push({ property: schema.completedOn, date: { on_or_after: finished } });
      } else {
        and.push(...done.map((s) => ({ property: schema.status, status: { does_not_equal: s.name } })));
      }
      return and;
    });
  }

  /** The member's unfinished tasks this sprint, or null if no sprint is running. */
  async openTasks(member: RosterEntry): Promise<Task[] | null> {
    const sprints = await this.currentSprints();
    return sprints.length ? this.unfinishedTasks(sprints, member.notionUserIds) : null;
  }

  /** Tasks with a Completed On date on or after this YYYY-MM-DD date, in any sprint. */
  async finishedSince(date: string): Promise<Task[] | undefined> {
    const { boards } = await this.schemas();
    if (!boards.some((b) => b.tasks.completedOn)) return undefined;
    const tasks = await this.fromBoards(({ tasks: { completedOn } }) =>
      completedOn ? [{ property: completedOn, date: { on_or_after: date } }] : undefined,
    );
    return tasks.sort((a, b) => (b.completedOn ?? "").localeCompare(a.completedOn ?? ""));
  }

  /** A task's page and the database it's in. The connection can read other pages too, so those are refused. */
  async taskPage(taskId: string): Promise<{ page: Json; board: Board }> {
    const { boards } = await this.schemas();
    const page = await this.request("GET", `pages/${encodeURIComponent(taskId)}`);
    const board = boards.find((b) => b.tasks.sourceId === page?.parent?.data_source_id);
    if (!board) throw new UserError("That task isn't in Notion any more. Press Refresh.");
    return { page, board };
  }

  /** Change a task's status, but only if this member is responsible for it. */
  async setStatus(taskId: string, statusId: string, member: RosterEntry): Promise<StatusOption> {
    const schemas = await this.schemas();
    const { page, board } = await this.taskPage(taskId);
    const schema = board.tasks;
    const task = parseTask(page, board);
    if (isHelping(task, member)) {
      throw new UserError(
        task.contributorIds.some((id) => member.notionUserIds.includes(id))
          ? `You're helping on "${task.name}". Only whoever is responsible for it, or a lead, can change its status.`
          : "That task isn't assigned to you anymore. Click Refresh.",
      );
    }
    const option = statusIn(schema.statuses, statusId, allStatuses(schemas));
    if (!option) throw new UserError(`"${task.name}" can't have that status. Click Refresh and pick another.`);
    const properties: Json = { [schema.status]: { status: { id: option.id } } };
    if (schema.completedOn) {
      properties[schema.completedOn] = { date: option.isDone ? { start: this.today() } : null };
    }
    await this.updatePage(taskId, properties);
    return option;
  }
}
