/**
 * The Assign tab in Deep View, where leads create tasks for other people.
 *
 * Someone is a lead if they have one of the Discord roles in bot.config.ts, or if
 * "Lead" is ticked on their row of the Discord ID database. That's checked here on
 * every request, not only when the page decides whether to show the tab.
 */

import settings from "../bot.config.ts";
import { UserError } from "./config.ts";
import type { Env } from "./config.ts";
import { DiscordError, discord } from "./discord.ts";
import { NotionError } from "./notion.ts";
import type { Notion, RosterEntry } from "./notion.ts";

/** Tasks per request, to stay inside Cloudflare's 50 requests a run. The page sends more in turns. */
export const MAX_NEW_TASKS = 15;
const MAX_NAME = 300;
export const MAX_PEOPLE = 25;

interface Role {
  id: string;
  name: string;
}

/** Discord can store a role's spaces as non-breaking ones, which look the same but don't compare equal. */
const roleKey = (name: string) => name.replace(/\s+/g, " ").trim().toLowerCase();

/** Whether a role is one of these, given by name (any capitalisation) or ID. */
export function roleMatches(role: Role, wanted: string[]): boolean {
  return wanted.some((w) => w.trim() === role.id || roleKey(w) === roleKey(role.name));
}

/** The programs someone's Discord roles put them in. By default a program's role has the program's name. */
export function programsOf(roles: Role[], programs: string[], programRoles: Record<string, string[]> = {}): string[] {
  return programs.filter((program) => roles.some((role) => roleMatches(role, programRoles[program] ?? [program])));
}

let cachedRoles: { guild: string; roles: Role[]; until: number } | undefined;

async function serverRoles(env: Env): Promise<Role[]> {
  if (cachedRoles?.guild === env.DISCORD_GUILD_ID && cachedRoles.until > Date.now()) return cachedRoles.roles;
  const roles: Role[] = await discord("GET", `/guilds/${env.DISCORD_GUILD_ID}/roles`, undefined, env.DISCORD_TOKEN);
  cachedRoles = { guild: env.DISCORD_GUILD_ID, roles, until: Date.now() + 5 * 60_000 };
  return roles;
}

export interface Lead {
  isLead: boolean;
  roles: Role[];
}

export async function leadStatus(env: Env, entry: RosterEntry): Promise<Lead> {
  let roles: Role[] = [];
  try {
    const [all, member] = await Promise.all([
      serverRoles(env),
      discord("GET", `/guilds/${env.DISCORD_GUILD_ID}/members/${entry.discordId}`, undefined, env.DISCORD_TOKEN),
    ]);
    roles = all.filter((role) => member.roles.includes(role.id));
  } catch (error) {
    // Not in the server, or Discord is having trouble: the Notion checkbox still counts
    if (!(error instanceof DiscordError && error.status === 404)) console.error("Couldn't read Discord roles", error);
  }
  return { isLead: !!entry.lead || roles.some((role) => roleMatches(role, settings.leads?.roles ?? [])), roles };
}

/** Each linked member's roles, by Discord ID. Empty if the bot can't read the member list. */
async function rolesByMember(env: Env): Promise<Map<string, Role[]>> {
  try {
    const [all, members] = await Promise.all([
      serverRoles(env),
      discord("GET", `/guilds/${env.DISCORD_GUILD_ID}/members?limit=1000`, undefined, env.DISCORD_TOKEN),
    ]);
    return new Map(members.map((m: any) => [m.user.id, all.filter((role) => m.roles.includes(role.id))]));
  } catch (error) {
    console.error("Couldn't read the member list", error);
    return new Map();
  }
}

/** What's the same for every lead: people with their programs, and the choices from Notion. */
async function loadBase(notion: Notion, env: Env) {
  const [schemas, roster, sprints, current, memberRoles] = await Promise.all([
    notion.schemas(),
    notion.roster(),
    notion.allSprints(),
    notion.currentSprints(),
    rolesByMember(env),
  ]);
  const programs = schemas.tasks.programOptions;
  const currentIds = new Set(current.map((s) => s.id));
  return {
    programs,
    sprints: sprints.map((s) => ({ ...s, current: currentIds.has(s.id) })),
    leadIds: new Set(roster.filter((entry) => entry.lead && entry.discordId).map((entry) => entry.discordId)),
    people: roster
      .filter((entry) => entry.notionUserIds.length)
      .map((entry) => ({
        id: entry.pageId,
        name: entry.name,
        programs: programsOf(memberRoles.get(entry.discordId) ?? [], programs, settings.leads?.programRoles),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    today: notion.today(),
  };
}

export type AssignOptions = Awaited<ReturnType<typeof assignOptions>>;

function forLead(base: Awaited<ReturnType<typeof loadBase>>, roles: Role[]) {
  const mine = programsOf(roles, base.programs, settings.leads?.programRoles);
  return {
    programs: base.programs.map((name) => ({ name, mine: mine.includes(name) })),
    sprints: base.sprints,
    people: base.people.map((person) => ({ ...person, mine: person.programs.some((p) => mine.includes(p)) })),
    today: base.today,
  };
}

/** Everything the Assign tab needs to fill in its menus, with the lead's own programs marked. */
export async function assignOptions(notion: Notion, env: Env, roles: Role[]) {
  return forLead(await loadBase(notion, env), roles);
}

let cachedBase: { notion: Notion; base: ReturnType<typeof loadBase>; until: number } | undefined;

/**
 * The same, for suggestions while someone types a command. Discord asks on every key press
 * and waits 3 seconds, so this is remembered for 2 minutes. Undefined if they aren't a lead.
 */
export async function choicesFor(notion: Notion, env: Env, member: any): Promise<AssignOptions | undefined> {
  if (cachedBase?.notion !== notion || cachedBase.until < Date.now()) {
    cachedBase = { notion, base: loadBase(notion, env), until: Date.now() + 2 * 60_000 };
  }
  try {
    const [base, all] = await Promise.all([cachedBase.base, serverRoles(env)]);
    const roles = all.filter((role) => (member.roles ?? []).includes(role.id));
    const isLead = base.leadIds.has(member.user.id) || roles.some((r) => roleMatches(r, settings.leads?.roles ?? []));
    return isLead ? forLead(base, roles) : undefined;
  } catch (error) {
    cachedBase = undefined;
    throw error;
  }
}

export function isDate(value: string): boolean {
  const time = Date.parse(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

export interface CreateResult {
  /** Which of the tasks sent were created, by position */
  created: { index: number; id: string }[];
  problems: { index: number; error: string }[];
}

/** Create tasks. Each succeeds or fails by itself, so the page can keep just the ones that failed. */
export async function createTasks(notion: Notion, lead: RosterEntry, input: unknown): Promise<CreateResult> {
  if (!Array.isArray(input) || !input.length) throw new UserError("Add at least one task.");
  if (input.length > MAX_NEW_TASKS) throw new UserError(`Send at most ${MAX_NEW_TASKS} tasks at a time.`);
  const [schemas, roster, sprints] = await Promise.all([notion.schemas(), notion.roster(), notion.allSprints()]);
  const people = new Map(roster.filter((r) => r.notionUserIds.length).map((r) => [r.pageId, r]));
  const result: CreateResult = { created: [], problems: [] };

  const createOne = async (raw: unknown, index: number) => {
    try {
      const task = (raw ?? {}) as Record<string, unknown>;
      const name = typeof task.name === "string" ? task.name.replace(/\s+/g, " ").trim() : "";
      if (!name) throw new UserError("Give the task a name.");
      if (name.length > MAX_NAME) throw new UserError(`Keep the name under ${MAX_NAME} characters.`);
      const program = task.program || undefined;
      if (program !== undefined && !schemas.tasks.programOptions.includes(program as string)) {
        throw new UserError(`"${program}" isn't a program in Notion.`);
      }
      const deadline = task.deadline || undefined;
      if (deadline !== undefined && !(typeof deadline === "string" && isDate(deadline))) {
        throw new UserError("That deadline isn't a real date.");
      }
      const sprintId = task.sprintId || undefined;
      if (sprintId !== undefined && !sprints.some((s) => s.id === sprintId)) {
        throw new UserError("That sprint isn't in Notion any more. Pick another.");
      }
      const ids = [...new Set(Array.isArray(task.people) ? task.people : [])];
      if (ids.length > MAX_PEOPLE) throw new UserError(`Share a task between at most ${MAX_PEOPLE} people.`);
      const assignees = ids.map((id) => {
        const person = people.get(id);
        if (!person) throw new UserError("Someone on this task isn't in the Discord ID database any more.");
        return person;
      });
      const id = await notion.createTask({
        name,
        program: program as string | undefined,
        deadline: deadline as string | undefined,
        sprintId: sprintId as string | undefined,
        assignees,
        assignedBy: lead.name,
      });
      result.created.push({ index, id });
    } catch (error) {
      if (!(error instanceof UserError)) console.error("Couldn't create a task", error);
      const denied = error instanceof NotionError && error.status === 403;
      result.problems.push({
        index,
        error: denied
          ? "The bot isn't allowed to add tasks. In Notion's connection settings, turn on Insert content."
          : error instanceof UserError
            ? error.message
            : "Notion didn't accept this one. Try again.",
      });
    }
  };
  // A few at once: Cloudflare stops a command's work after 30 seconds, and Notion takes about 3 a second
  for (let i = 0; i < input.length; i += 3) {
    await Promise.all(input.slice(i, i + 3).map((raw, n) => createOne(raw, i + n)));
  }
  result.created.sort((a, b) => a.index - b.index);
  result.problems.sort((a, b) => a.index - b.index);
  return result;
}
