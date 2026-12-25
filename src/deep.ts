/**
 * Deep View: the full task board web page. The page itself is in web/ and is served
 * from /deep/. This is its API, under /deep/api/.
 *
 * Two ways in, so nobody types a password:
 *   - a private link from the Deep View button, signed by the Worker, valid for an hour
 *   - inside Discord as an Activity, where Discord's own one-click authorization says who it is
 */

import { UserError } from "./config.ts";
import type { Env } from "./config.ts";
import { API } from "./discord.ts";
import { errorMessage, notionFor } from "./interactions.ts";
import { daysUntil, isHelping, isLate, sprintNames, sprintsOf, taskUrl } from "./notion.ts";
import type { Notion, RosterEntry, Schemas, StatusOption, Task } from "./notion.ts";
import { addDays } from "./brief.ts";
import { editTasks, MAX_EDITS, programBoard } from "./program.ts";
import { assignOptions, createTasks, leadStatus, MAX_NEW_TASKS } from "./assign.ts";

export const DEEP_PATH = "/deep/";
export const LINK_MINUTES = 60;
/** Changes per request, to stay inside Cloudflare's 50 requests a run. The page sends more in turns. */
export const MAX_CHANGES = 15;
const UNDO_MINUTES = 10;

class AuthError extends UserError {}

// --- Private links ----------------------------------------------------------------

const encoder = new TextEncoder();
const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64Url = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** Signed with the bot token, so resetting the token cancels every link. */
function linkKey(env: Env): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(env.DISCORD_TOKEN), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

/** The purpose is signed too, so a token made for one thing can't be used for another. */
async function sign(env: Env, purpose: string, data: object): Promise<string> {
  const payload = toBase64Url(encoder.encode(JSON.stringify(data)));
  const signature = await crypto.subtle.sign("HMAC", await linkKey(env), encoder.encode(`${purpose}:${payload}`));
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

/** What was signed, or undefined if it's forged or expired. */
async function unsign(env: Env, purpose: string, token: string, now: number): Promise<any> {
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return undefined;
  try {
    const valid = await crypto.subtle.verify(
      "HMAC",
      await linkKey(env),
      fromBase64Url(signature),
      encoder.encode(`${purpose}:${payload}`),
    );
    if (!valid) return undefined;
    const data = JSON.parse(new TextDecoder().decode(fromBase64Url(payload)));
    return typeof data.e === "number" && now < data.e ? data : undefined;
  } catch {
    return undefined;
  }
}

export function makeLinkToken(env: Env, discordId: string, now = Date.now()): Promise<string> {
  return sign(env, "deep-view", { u: discordId, e: now + LINK_MINUTES * 60_000 });
}

/** The Discord ID a link was made for, or undefined if it's forged or expired. */
export async function readLinkToken(env: Env, token: string, now = Date.now()): Promise<string | undefined> {
  const data = await unsign(env, "deep-view", token, now);
  return typeof data?.u === "string" ? data.u : undefined;
}

export async function deepLink(env: Env, origin: string, discordId: string): Promise<string> {
  // After "#", so the link never reaches any server's logs
  return `${origin}${DEEP_PATH}#t=${await makeLinkToken(env, discordId)}`;
}

// --- Inside Discord, as an Activity --------------------------------------------------

const signedIn = new Map<string, { id: string; until: number }>();

/** Swap the code from Discord's authorize prompt for an access token. */
async function exchangeCode(env: Env, code: string): Promise<string> {
  if (!env.DISCORD_CLIENT_SECRET) {
    throw new UserError("Deep View isn't set up as an Activity yet: the bot has no DISCORD_CLIENT_SECRET. Run npm run setup.");
  }
  const response = await fetch(`${API}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.DISCORD_APPLICATION_ID,
      client_secret: env.DISCORD_CLIENT_SECRET,
      grant_type: "authorization_code",
      code,
    }),
  });
  const data: any = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    console.error("Discord token exchange failed", response.status, data.error);
    throw new AuthError("Discord didn't accept the sign-in. Close the board and open it again.");
  }
  return data.access_token;
}

/** Who an Activity access token belongs to, asked of Discord and remembered for 10 minutes. */
async function userFromAccessToken(token: string): Promise<string> {
  const cached = signedIn.get(token);
  if (cached && cached.until > Date.now()) return cached.id;
  const response = await fetch(`${API}/users/@me`, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new AuthError("Your Discord sign-in has expired. Close the board and open it again.");
  const user: any = await response.json();
  if (signedIn.size > 500) signedIn.clear();
  signedIn.set(token, { id: user.id, until: Date.now() + 10 * 60_000 });
  return user.id;
}

async function caller(request: Request, env: Env): Promise<string> {
  const [kind, value] = (request.headers.get("Authorization") ?? "").split(" ");
  if (kind === "Link" && value) {
    const id = await readLinkToken(env, value);
    if (!id) throw new AuthError("This link has expired. Click Deep View in Discord for a new one.");
    return id;
  }
  if (kind === "Bearer" && value) return userFromAccessToken(value);
  throw new AuthError("Open Deep View from the button in Discord.");
}

// --- The board ---------------------------------------------------------------------

export interface BoardTask {
  id: string;
  name: string;
  url: string;
  program: string | null;
  /** A team inside the program, like SUAS */
  team: string | null;
  /** Like Structures. Usually one. */
  subteams: string[];
  /** Which database it's in, for its statuses and sprints */
  board: string;
  /** Finished subtasks, like "1 of 2" */
  subtasks: string | null;
  /** The main task's name, if this is a subtask */
  partOf: string | null;
  status: string;
  deadline: { value: string; hasTime: boolean } | null;
  late: boolean;
  /** Days until a date-only deadline, in the team's timezone. Negative when late. */
  daysLeft: number | null;
  /** The sprint's name; only filled in on the board */
  sprint: string | null;
  /** Whether the task is in the current sprint */
  current: boolean;
}

export function boardTask(task: Task, now: Date, timezone: string): BoardTask {
  const deadline = task.deadline ?? null;
  const daysLeft = daysUntil(task, now, timezone);
  return {
    id: task.id,
    name: task.name,
    url: taskUrl(task.id),
    program: task.program ?? null,
    team: task.team ?? null,
    subteams: task.subteams,
    board: task.board,
    subtasks: task.subtasks ?? null,
    partOf: task.partOf ?? null,
    status: task.status,
    deadline,
    late: isLate(task, now, timezone),
    daysLeft,
    sprint: null,
    current: false,
  };
}

/** Each database's own statuses, by the board they're for. */
export const statusLists = (schemas: Schemas): Record<string, StatusOption[]> =>
  Object.fromEntries(schemas.boards.map((b) => [b.key, b.tasks.statuses]));

export type Scope = "current" | "all";

async function board(notion: Notion, member: RosterEntry, scope: Scope) {
  const [sprints, schemas] = await Promise.all([notion.allSprints(), notion.schemas()]);
  const current = sprints.filter((s) => s.current);
  const tasks =
    scope === "all" || current.length
      ? await notion.unfinishedTasks(scope === "all" ? "any" : current, member.notionUserIds)
      : null;
  const now = new Date();
  const today = notion.today(now);
  return {
    member: { name: member.name },
    scope,
    sprint: sprintNames(sprintsOf(current, tasks ?? [])),
    statuses: statusLists(schemas),
    tasks:
      tasks?.map((task) => {
        // A task in several sprints shows the current one, else the next, else the latest
        const sprint = sprints.find((s) => task.sprintIds.includes(s.id));
        const helping = isHelping(task, member);
        return {
          ...boardTask(task, now, notion.timezone),
          sprint: sprint?.name ?? null,
          current: !!sprint?.current,
          /** They're a contributor: someone else is responsible, so they can't change it */
          helping,
          owner: helping ? task.assigneeNames.join(", ") || null : null,
        };
      }) ?? null,
    today,
    weekEnd: addDays(today, 7),
  };
}

async function member(notion: Notion, discordId: string): Promise<RosterEntry | undefined> {
  const entry = await notion.findMember(discordId);
  return entry?.notionUserIds.length ? entry : undefined;
}

const reply = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

/** Everything under /deep/api/. */
export async function handleDeepApi(request: Request, env: Env, route: string): Promise<Response> {
  try {
    if (route === "config" && request.method === "GET") {
      return reply({ clientId: env.DISCORD_APPLICATION_ID });
    }
    if (route === "token" && request.method === "POST") {
      const { code } = (await request.json().catch(() => ({}))) as { code?: string };
      if (typeof code !== "string" || !code) return reply({ error: "No sign-in code." }, 400);
      return reply({ access_token: await exchangeCode(env, code) });
    }

    const discordId = await caller(request, env);
    const notion = notionFor(env);
    const entry = await member(notion, discordId);
    if (!entry) {
      return reply({
        notLinked: true,
        message: "You're not linked to Notion yet. Ask a server admin to run /linkall or /linkmember.",
      });
    }

    if (route === "board" && request.method === "GET") {
      const scope: Scope = new URL(request.url).searchParams.get("scope") === "all" ? "all" : "current";
      const [data, lead] = await Promise.all([board(notion, entry, scope), leadStatus(env, entry)]);
      return reply({ ...data, isLead: lead.isLead });
    }

    if (["program", "edit", "restore"].includes(route)) {
      const lead = await leadStatus(env, entry);
      if (!lead.isLead) return reply({ error: "Only leads can see a program's tasks." }, 403);
      if (route === "program" && request.method === "GET") {
        const query = new URL(request.url).searchParams;
        return reply(await programBoard(notion, env, lead, query.get("scope") === "all" ? "all" : "current", query.get("finished") === "1"));
      }
      const body = (await request.json().catch(() => ({}))) as { taskIds?: unknown; change?: unknown; undo?: unknown };
      if (route === "edit" && request.method === "POST") {
        const ids = [...new Set(Array.isArray(body.taskIds) ? body.taskIds.filter((id): id is string => typeof id === "string") : [])];
        if (!ids.length) return reply({ error: "Pick a task to change." }, 400);
        if (ids.length > MAX_EDITS) return reply({ error: `Send at most ${MAX_EDITS} tasks at a time.` }, 400);
        const { changed, problems, before } = await editTasks(notion, lead, ids, body.change);
        // Signed, so undo can only put back what this lead just changed
        const undo = before.length ? await sign(env, "restore", { u: discordId, b: before, e: Date.now() + UNDO_MINUTES * 60_000 }) : null;
        return reply({ changed, problems, undo });
      }
      if (route === "restore" && request.method === "POST") {
        const made = typeof body.undo === "string" ? await unsign(env, "restore", body.undo, Date.now()) : undefined;
        if (made?.u !== discordId) return reply({ error: "It's too late to undo that. Change it back by hand." }, 400);
        let failed = 0;
        for (const [id, properties] of made.b) {
          try {
            await notion.updatePage(id, properties);
          } catch (error) {
            console.error("Couldn't undo a change", error);
            failed++;
          }
        }
        return reply({ restored: made.b.length - failed, failed });
      }
    }

    if (["assign", "create", "undo"].includes(route)) {
      const lead = await leadStatus(env, entry);
      if (!lead.isLead) return reply({ error: "Only leads can assign tasks." }, 403);
      if (route === "assign" && request.method === "GET") return reply(await assignOptions(notion, env, lead.roles));
      const body = (await request.json().catch(() => ({}))) as { tasks?: unknown; undo?: unknown };
      if (route === "create" && request.method === "POST") {
        const result = await createTasks(notion, entry, body.tasks);
        // Proof that this lead made exactly these tasks, so undo can't delete anything else
        const ids = result.created.map((t) => t.id);
        const undo = ids.length ? await sign(env, "undo", { u: discordId, i: ids, e: Date.now() + UNDO_MINUTES * 60_000 }) : null;
        return reply({ ...result, undo });
      }
      if (route === "undo" && request.method === "POST") {
        const made = typeof body.undo === "string" ? await unsign(env, "undo", body.undo, Date.now()) : undefined;
        if (made?.u !== discordId) return reply({ error: "It's too late to undo that. Delete the tasks in Notion instead." }, 400);
        let removed = 0;
        const ids: string[] = made.i.slice(0, MAX_NEW_TASKS);
        for (const id of ids) {
          try {
            await notion.trashPage(id);
            removed++;
          } catch (error) {
            console.error("Couldn't undo a task", error);
          }
        }
        return reply({ removed, failed: ids.length - removed });
      }
    }

    if (route === "set" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as { taskIds?: unknown; statusId?: unknown };
      const taskIds = Array.isArray(body.taskIds) ? body.taskIds.filter((id): id is string => typeof id === "string") : [];
      if (!taskIds.length || typeof body.statusId !== "string") return reply({ error: "Pick a task and a status." }, 400);
      if (taskIds.length > MAX_CHANGES) return reply({ error: `Send at most ${MAX_CHANGES} tasks at a time.` }, 400);
      const changed: string[] = [];
      const problems: string[] = [];
      for (const taskId of taskIds) {
        try {
          await notion.setStatus(taskId, body.statusId, entry);
          changed.push(taskId);
        } catch (error) {
          if (!(error instanceof UserError)) throw error;
          problems.push(error.message);
        }
      }
      return reply({ changed, problems });
    }
    return reply({ error: "Not found." }, 404);
  } catch (error) {
    if (error instanceof AuthError) return reply({ error: error.message, signIn: true }, 401);
    console.error("Deep View request failed", error);
    notionFor(env).forgetSchemas();
    return reply({ error: errorMessage(error) }, error instanceof UserError ? 400 : 500);
  }
}
