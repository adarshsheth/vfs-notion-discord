import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import settings from "../bot.config.ts";
import { addDays, briefMessage, dueBriefs, loadBriefData } from "../src/brief.ts";
import { parseNotionId, todayIn, type Env } from "../src/config.ts";
import { configProblems, type Brief } from "../src/settings.ts";
import { cardTasks, checkedTasks, PAGE_SIZE, tasksCard } from "../src/dashboard.ts";
import { nameKey, planLinks, toGuildMember } from "../src/linkall.ts";
import { makeLinkToken, readLinkToken } from "../src/deep.ts";
import { programsOf, roleMatches } from "../src/assign.ts";
import { parseDate, parseLine, parseList, programWith } from "../src/parse.ts";
import { bulkAddForm } from "../src/quickadd.ts";
import { COMMANDS, commandsSignature } from "../src/commands.ts";
import worker, { onSchedule } from "../src/index.ts";
import { Notion, isLate, type Task } from "../src/notion.ts";
import { sync } from "../src/sync.ts";
import { findWorkerUrl, ownershipMessage, parseWhoami, subdomainSignupLink } from "../scripts/setup.ts";
import { FakeNotion, ROSTER_DB, TASKS_DB, VFD_DB, rosterPage, taskPage, vfdPage } from "./fakes.ts";

const TZ = settings.timezone;
const ROLES = [
  { id: "100", name: "Leadership" },
  { id: "101", name: "uplift" },
  { id: "102", name: "A3M" },
];
let fake: FakeNotion;
let discordCalls: { method: string; path: string; body: any }[];
let guildMembers: any[];
let env: Env;
let keys: CryptoKeyPair;

beforeEach(async () => {
  fake = new FakeNotion();
  discordCalls = [];
  guildMembers = [];
  keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
  env = {
    DISCORD_TOKEN: "bot-token",
    DISCORD_PUBLIC_KEY: Buffer.from(raw).toString("hex"),
    DISCORD_APPLICATION_ID: "app",
    DISCORD_GUILD_ID: "guild",
    NOTION_TOKEN: "notion",
    NOTION_TASKS_DB_ID: TASKS_DB,
    NOTION_ROSTER_DB_ID: ROSTER_DB,
  };
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://api.notion.com/")) return fake.handle(url, init);
    if (url.endsWith("/commands") && (init?.method ?? "GET") === "GET") return Response.json([]);
    if (url.includes("/guilds/guild/members?")) return Response.json(guildMembers);
    if (url.endsWith("/guilds/guild/roles")) return Response.json(ROLES);
    if (url.includes("/guilds/guild/members/")) {
      const found = guildMembers.find((m) => url.endsWith(`/${m.user.id}`));
      return found ? Response.json(found) : Response.json({}, { status: 404 });
    }
    if (url.endsWith("/oauth2/token")) {
      const form = new URLSearchParams(String(init?.body));
      return form.get("code") === "good" && form.get("client_secret") === "secret"
        ? Response.json({ access_token: "access" })
        : Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    if (url.endsWith("/users/@me")) {
      const bearer = (init?.headers as Record<string, string>)?.Authorization;
      return bearer === "Bearer access" ? Response.json({ id: "42" }) : new Response("", { status: 401 });
    }
    discordCalls.push({
      method: init?.method ?? "GET",
      path: url.replace("https://discord.com/api/v10", ""),
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    });
    return Response.json({ id: "message" });
  });
});
afterEach(() => vi.unstubAllGlobals());

const notion = () => new Notion(env, (url, init) => fake.handle(url, init));

/** Send an interaction to the Worker the way Discord does, signed. */
async function send(interaction: object, sign = true) {
  const body = JSON.stringify({ guild_id: "guild", token: "tok", member: { user: { id: "42" } }, ...interaction });
  const timestamp = "1700000000";
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, keys.privateKey, new TextEncoder().encode(timestamp + body));
  const pending: Promise<unknown>[] = [];
  const response = await worker.fetch(
    new Request("https://bot.example/", {
      method: "POST",
      body,
      headers: {
        "X-Signature-Ed25519": Buffer.from(new Uint8Array(signature)).toString("hex").replace(/^./, sign ? "$&" : "0"),
        "X-Signature-Timestamp": sign ? timestamp : "1",
      },
    }),
    env,
    { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} } as any,
  );
  await Promise.all(pending);
  return { status: response.status, json: response.status === 200 ? await response.json() : null };
}

const lastEdit = () => [...discordCalls].reverse().find((c) => c.path.endsWith("/messages/@original"))?.body;
const parts = (message: any): any[] =>
  (message.components ?? []).flatMap((c: any) => [c, ...parts(c), ...(c.accessory ? [c.accessory] : [])]);
const texts = (message: any) => parts(message).filter((c) => c.type === 10).map((c) => c.content).join("\n");

describe("Discord requests", () => {
  it("answers Discord's ping and rejects unsigned requests", async () => {
    expect((await send({ type: 1 })).json).toEqual({ type: 1 });
    expect((await send({ type: 1 }, false)).status).toBe(401);
  });

  it("ignores other servers", async () => {
    const { json } = await send({ type: 3, guild_id: "elsewhere", data: { custom_id: "taskbot:view" } });
    expect((json as any).data.content).toMatch(/only works in its own server/);
  });

  /** Everything inside a card, flattened, so tests can find parts by type. */
  it("shows a member their task card, then updates tasks", async () => {
    const first = await send({ type: 3, data: { custom_id: "taskbot:view" } });
    expect(first.json).toEqual({ type: 5, data: { flags: 64 } });
    const list = lastEdit();
    expect(list.flags).toBe(1 << 15);
    expect(list.content).toBeUndefined();
    expect(list.components[0].type).toBe(17);
    expect(texts(list)).toMatch(/Sprint 4.*3 open.*1 late/);
    expect(texts(list)).toMatch(/Late \(one\)/);
    expect(texts(list)).toMatch(/\*\*Late\*\*/);
    expect(texts(list)).toMatch(/days late  ·  Uplift  ·  To Do/);
    expect(texts(list)).not.toMatch(/Someone else/);
    const doneButtons = parts(list).filter((c) => c.type === 2 && c.label === "Done").map((c) => c.custom_id);
    expect(doneButtons).toEqual(["taskbot:v2:done:0:t-late", "taskbot:v2:done:0:t-soon", "taskbot:v2:done:0:t-none"]);
    expect(cardTasks(list).map((t) => t.name)).toEqual(["Late (one)", "Later", "No deadline"]);

    // One click on Done
    await send({ type: 3, data: { custom_id: "taskbot:v2:done:0:t-late" }, message: list });
    const [path, props] = fake.updates()[0];
    expect(path).toBe("pages/t-late");
    expect(props.Status).toEqual({ status: { id: "s3" } });
    expect(props["Completed On"].date.start).toBe(todayIn(TZ));
    expect(texts(lastEdit())).toMatch(/Late \(one\)\*\* is done/);

    // Any other status, through the menus
    await send({ type: 3, data: { custom_id: "taskbot:v2:pick:0", values: ["t-soon"] }, message: list });
    const statusMenu = parts(lastEdit()).find((c) => c.custom_id === "taskbot:v2:status:0:t-soon");
    expect(statusMenu.options.find((o: any) => o.value === "s1").description).toBe("Current status");
    await send({ type: 3, data: { custom_id: "taskbot:v2:status:0:t-soon", values: ["s2"] }, message: list });
    expect(fake.updates()[1]).toEqual(["pages/t-soon", { Status: { status: { id: "s2" } }, "Completed On": { date: null } }]);
    expect(texts(lastEdit())).toMatch(/is now In Progress/);
  });

  it("marks several tasks done from the checkbox pop-up", async () => {
    await send({ type: 3, data: { custom_id: "taskbot:view" } });
    const list = lastEdit();
    const opened = await send({ type: 3, data: { custom_id: "taskbot:v2:bulk:0" }, message: list });
    expect(opened.json.type).toBe(9);
    const group = opened.json.data.components[0].component;
    expect(group.type).toBe(22);
    expect(group.options.map((o: any) => o.label)).toEqual(["Late (one)", "Later", "No deadline"]);

    const submitted = { custom_id: opened.json.data.custom_id, components: [{ type: 18, component: { type: 22, custom_id: group.custom_id, values: ["t-late", "t-none", "t-other"] } }] };
    expect(checkedTasks(submitted)).toEqual(["t-late", "t-none", "t-other"]);
    const reply = await send({ type: 5, data: submitted });
    expect(reply.json).toEqual({ type: 6 });
    expect(fake.updates().map(([p]) => p)).toEqual(["pages/t-late", "pages/t-none"]);
    expect(texts(lastEdit())).toMatch(/Marked 2 tasks done. 1 couldn't be changed/);
  });

  it("pages long lists and stays inside Discord's limits", () => {
    const tasks: Task[] = Array.from({ length: 20 }, (_, i) => ({
      id: `t${i}`, name: "*_[x]".repeat(40), status: "To Do", program: "Uplift",
      deadline: { value: "2020-01-01", hasTime: false }, assigneeIds: ["u1"], assigneeNames: [], contributorIds: [], supporting: [], subteams: [], board: "main", sprintIds: [],
    }));
    const statuses = [{ id: "s1", name: "To Do", isDone: false }];
    const sprint = { id: "s", name: "Sprint 4", board: "main", current: true };
    const member = { pageId: "r", name: "Sam", notionUserIds: ["u1"], discordId: "42", discordName: "", linkNotes: "" };
    const message = tasksCard(member, [sprint], tasks, () => statuses, new Date(), TZ, { page: 2, selectedId: "t17", notice: "x".repeat(2000) });
    expect(parts(message).length).toBeLessThanOrEqual(40);
    expect(texts(message).length).toBeLessThanOrEqual(4000);
    expect(texts(message)).toMatch(/page 3 of 3/);
    expect(cardTasks(message).map((t) => t.id)).toEqual(tasks.slice(2 * PAGE_SIZE).map((t) => t.id));
    expect(parts(message).find((c) => c.custom_id === "taskbot:v2:page:3").disabled).toBe(true);

    // The busiest page: every deadline group, a task picked, and paging
    const now = new Date("2026-06-15T12:00:00Z");
    const due = (days: number | null) =>
      days === null ? undefined : { value: new Date(now.getTime() + days * 86_400_000).toISOString().slice(0, 10), hasTime: false };
    const mixed: Task[] = [-3, -1, 2, 5, 20, 30, null, null, null, null].map((days, i) => ({
      ...tasks[0], id: `m${i}`, deadline: due(days),
    }));
    const busiest = tasksCard(member, [sprint], mixed, () => statuses, now, TZ, { page: 0, selectedId: "m0", notice: "x" });
    expect(texts(busiest)).toMatch(/Late[\s\S]*Due this week[\s\S]*Later[\s\S]*No deadline/);
    expect(parts(busiest).length).toBeLessThanOrEqual(40);
  });

  it("won't change someone else's task", async () => {
    await send({ type: 3, data: { custom_id: "taskbot:v2:done:0:t-other" } });
    expect(fake.updates()).toEqual([]);
    expect(discordCalls.at(-1)!.body.content).toMatch(/isn't assigned to you/);
    await send({ type: 3, data: { custom_id: "taskbot:status", values: ["s3"] } });
    expect(discordCalls.length).toBe(1); // old buttons get a direct reply instead
  });

  it("tells unlinked members what to do", async () => {
    await send({ type: 3, member: { user: { id: "7" } }, data: { custom_id: "taskbot:view" } });
    expect(lastEdit().components[0].components[0].content).toMatch(/\/linkmember/);
  });

  it("explains setup problems instead of failing silently", async () => {
    delete fake.sources.tasks.Sprint;
    await send({ type: 3, data: { custom_id: "taskbot:view" } });
    expect(lastEdit().content).toMatch(/Turn on sprints/);
  });

  it("posts the dashboard and links members", async () => {
    await send({ type: 2, channel_id: "c1", data: { name: "deploydashboard" } });
    const post = discordCalls.find((c) => c.path === "/channels/c1/messages")!;
    expect(post.body.components[0].components.map((b: any) => [b.label, b.custom_id])).toEqual([
      ["Legacy View", "taskbot:view"],
      ["Deep View", "taskbot:deep"],
    ]);

    const auto = await send({ type: 4, data: { name: "linkmember", options: [{ name: "person", value: "", focused: true }] } });
    expect((auto.json as any).data.choices.map((c: any) => c.name)).toEqual(["Alex", "Sam (already linked)"]);

    await send({ type: 2, data: { name: "linkmember", options: [{ name: "member", value: "42" }, { name: "person", value: "r2" }] } });
    expect(fake.updates()).toEqual([
      ["pages/r1", { "Discord ID": { rich_text: [] } }],
      ["pages/r2", { "Discord ID": { rich_text: [{ text: { content: "42" } }] } }],
    ]);
    expect(lastEdit().content).toMatch(/linked to \*\*Alex\*\*/);
  });
});

describe("Notion", () => {
  it("filters by person, current sprint and every finished status", async () => {
    const n = notion();
    await n.openTasks((await n.findMember("42"))!);
    expect(fake.last("POST", "data_sources/tasks")!.filter).toEqual({
      and: [
        { or: [{ property: "Assignee", people: { contains: "u1" } }] },
        { or: [{ property: "Sprint", relation: { contains: "sprint-now" } }] },
        { property: "Status", status: { does_not_equal: "Done" } },
        { property: "Status", status: { does_not_equal: "Cancelled" } },
      ],
    });
  });

  it("tells 'no sprint' apart from 'no tasks'", async () => {
    fake.rows.sprints = [];
    const n = notion();
    const member = (await n.findMember("42"))!;
    const tasks = await n.openTasks(member);
    expect(tasks).toBeNull();
    expect(tasksCard(member, [], tasks, () => [], new Date(), TZ).components[0].components[0].content).toMatch(/no current sprint/);
  });

  it("finds a current sprint by dates when there's no sprint status", async () => {
    fake.sources.sprints = { Dates: { type: "date" } };
    fake.rows.sprints = [
      { id: "old", properties: { Dates: { date: { start: "2020-01-01", end: "2020-01-14" } } } },
      { id: "now", properties: { Dates: { date: { start: "2020-01-01", end: "2999-01-01" } } } },
    ];
    expect((await notion().currentSprints()).map((s) => s.id)).toEqual(["now"]);
  });

  it("treats a task due today as not late yet", () => {
    const now = new Date("2026-01-05T23:00:00Z"); // 5pm in Chicago
    const due = (value: string): Task => ({
      id: "t",
      name: "x",
      status: "To Do",
      deadline: { value, hasTime: false },
      assigneeIds: [],
      assigneeNames: [],
      contributorIds: [],
      supporting: [], subteams: [],
      board: "main",
      sprintIds: [],
    });
    expect(isLate(due("2026-01-05"), now, TZ)).toBe(false);
    expect(isLate(due("2026-01-04"), now, TZ)).toBe(true);
  });

  it("names every missing property", async () => {
    delete fake.sources.tasks.Assignee;
    delete fake.sources.tasks.Sprint;
    await expect(notion().schemas()).rejects.toThrow(/RE.*Sprint/);
  });
});

describe("background sync", () => {
  it("fills in Completed On and Team Member, and clears reopened tasks", async () => {
    fake.rows.tasks = [
      taskPage("done", "Finished in Notion", { status: "Done", teamMember: ["r1"] }),
      taskPage("reopened", "Reopened", { status: "In Progress", completedOn: "2026-01-01", teamMember: ["r1"] }),
      taskPage("new", "Just assigned", { assignee: "u2" }),
      taskPage("stranger", "Assignee not in roster", { assignee: "u9" }),
    ];
    const counts = await sync(notion());
    expect(counts).toEqual({ completed: 1, reopened: 1, linked: 1 });
    expect(Object.fromEntries(fake.updates())).toEqual({
      "pages/done": { "Completed On": { date: { start: todayIn(TZ) } } },
      "pages/reopened": { "Completed On": { date: null } },
      "pages/new": { "Team Member": { relation: [{ id: "r2" }] } },
    });
  });
});

describe("setup helpers", () => {
  it.each([TASKS_DB, `https://app.notion.com/p/${TASKS_DB}?v=${"c".repeat(32)}`, `https://www.notion.so/team/Tasks-${TASKS_DB}`])(
    "reads a Notion ID from %s",
    (value) => expect(parseNotionId(value)).toBe(TASKS_DB),
  );

  it("warns when the bot could be lost with one person's account", () => {
    const person = (id: string, role: string) => ({ membership_state: 2, role, user: { id } });
    const team = { name: "Design", owner_user_id: "1", members: [person("1", "admin")] };
    expect(ownershipMessage({ team: null })).toMatch(/one person's/);
    expect(ownershipMessage({ team })).toMatch(/Only one person/);
    team.members.push(person("2", "developer"));
    expect(ownershipMessage({ team })).toMatch(/✅/);
  });

  it("only shows members the commands meant for them", () => {
    const open = COMMANDS.filter((c: any) => !c.default_member_permissions).map((c) => c.name);
    expect(open).toEqual(["howto", "deepview", "quickadd", "bulkadd"]);
  });
});

describe("setup helpers", () => {
  it("reads the Cloudflare login and the Worker address from wrangler's output", () => {
    const whoami = [
      "👋 You are logged in with an OAuth Token, associated with the email team@example.com.",
      "┌──────────────────────┬──────────────────────────────────┐",
      "│ Account Name         │ Account ID                       │",
      "├──────────────────────┼──────────────────────────────────┤",
      "│ Team's Account       │ c2c4ab117f61cd87fa59050c18692271 │",
      "└──────────────────────┴──────────────────────────────────┘",
    ].join("\n");
    expect(parseWhoami(whoami)).toEqual({
      email: "team@example.com",
      accounts: [["c2c4ab117f61cd87fa59050c18692271", "Team's Account"]],
    });
    expect(parseWhoami("You are not authenticated.")).toBeUndefined();
    const deploy = "Deployed notion-task-bot triggers (0.83 sec)\n  https://notion-task-bot.team.workers.dev\n  schedule: */15 * * * *";
    expect(findWorkerUrl(deploy)).toBe("https://notion-task-bot.team.workers.dev");
    expect(findWorkerUrl("no address")).toBeUndefined();
    const noSubdomain =
      "You need to register a workers.dev subdomain before publishing to workers.dev\n" +
      "or register a workers.dev subdomain here:\n  https://dash.cloudflare.com/1eb90619d2debe8649013d525203a7b1/workers/onboarding\n";
    expect(subdomainSignupLink(noSubdomain)).toBe("https://dash.cloudflare.com/1eb90619d2debe8649013d525203a7b1/workers-and-pages");
    expect(subdomainSignupLink("Some other error")).toBeUndefined();
  });
});

describe("weekly briefs", () => {
  const brief: Brief = { name: "Uplift", programs: ["Uplift"], channel: "123456789012345678", days: ["Monday"], time: "09:00" };
  // 2026-12-21 is a Monday; 9:00 in Chicago is 15:00 UTC in winter
  const monday9am = new Date("2026-12-21T15:00:00Z");

  it("is due in the 15 minutes from its time, on its days, only with a channel", () => {
    expect(dueBriefs([brief], monday9am, TZ)).toEqual([brief]);
    expect(dueBriefs([brief], new Date("2026-12-21T15:14:00Z"), TZ)).toEqual([brief]);
    expect(dueBriefs([brief], new Date("2026-12-21T15:15:00Z"), TZ)).toEqual([]);
    expect(dueBriefs([brief], new Date("2026-12-21T14:59:00Z"), TZ)).toEqual([]);
    expect(dueBriefs([brief], new Date("2026-12-22T15:00:00Z"), TZ)).toEqual([]);
    expect(dueBriefs([{ ...brief, channel: "" }], monday9am, TZ)).toEqual([]);
  });

  it("lists late, due-soon and finished tasks for its programs only", async () => {
    const today = todayIn(TZ);
    fake.rows.tasks = [
      taskPage("t-late", "Late one", { deadline: addDays(today, -2) }),
      taskPage("t-soon", "Soon one", { deadline: addDays(today, 3), assignee: "u2" }),
      taskPage("t-far", "Far one", { deadline: addDays(today, 30) }),
      taskPage("t-a3m", "Other team", { deadline: addDays(today, -2), program: "A3M" }),
      taskPage("t-done", "Done one", { status: "Done", completedOn: addDays(today, -1) }),
    ];
    const n = notion();
    const data = await loadBriefData(n, [brief]);
    const message = briefMessage(brief, data, new Date(), TZ);
    const [late, soon, people, finished] = message.embeds[0].fields;
    expect(message.embeds[0].description).toMatch(/Sprint 4/);
    expect(late.name).toBe("🚨 Late (1)");
    expect(late.value).toMatch(/Late one.*<@42>/); // Sam is linked, so shown as a mention
    expect(soon.value).toMatch(/Soon one.*Alex/); // Alex isn't, so shown by name
    expect(soon.value).not.toMatch(/Far one/);
    expect(people.value).toMatch(/<@42>: 2 open, 1 late/);
    expect(finished.value).toMatch(/Done one/);
    expect(JSON.stringify(message)).not.toMatch(/Other team/);
    expect(message.allowed_mentions).toEqual({ parse: [] });

    const pinged = briefMessage({ ...brief, pingPeople: true }, data, new Date(), TZ);
    expect(pinged.content).toBe("Late tasks: <@42>");
    expect(pinged.allowed_mentions).toEqual({ users: ["42"] });
  });

  it("posts due briefs on schedule and updates the commands", async () => {
    const original = settings.briefs;
    settings.briefs = [brief];
    try {
      await onSchedule(env, monday9am);
    } finally {
      settings.briefs = original;
    }
    const post = discordCalls.find((c) => c.path === `/channels/${brief.channel}/messages`);
    expect(post?.body.embeds[0].title).toBe("📋 Uplift brief");
    expect(discordCalls.some((c) => c.method === "PUT" && c.path.endsWith("/commands"))).toBe(true);
  });

  it("previews a brief privately, or posts it", async () => {
    const original = settings.briefs;
    settings.briefs = [brief];
    try {
      const command = (options: object[]) => send({ type: 2, data: { name: "previewbrief", options } });
      const preview = await command([{ name: "brief", value: "uplift" }]);
      expect(preview.json.data.flags).toBe(64);
      expect(lastEdit().content).toMatch(/only you can see/);
      expect(lastEdit().embeds[0].title).toBe("📋 Uplift brief");

      await command([{ name: "brief", value: "Uplift" }, { name: "post", value: true }]);
      expect(discordCalls.some((c) => c.path === `/channels/${brief.channel}/messages`)).toBe(true);

      const unknown = await command([{ name: "brief", value: "Nope" }]);
      expect(unknown.json.data.content).toMatch(/no brief called that/);
    } finally {
      settings.briefs = original;
    }
  });

  it("checks bot.config.ts", () => {
    expect(configProblems(settings)).toEqual([]);
    const problems = configProblems({
      ...settings,
      timezone: "CST",
      briefs: [{ ...brief, channel: "#general", days: ["Mon" as any], time: "9am", show: ["everything" as any] }],
    });
    expect(problems.join("\n")).toMatch(/timezone "CST"/);
    expect(problems.join("\n")).toMatch(/channel ID/);
    expect(problems.join("\n")).toMatch(/"Mon" isn't a day/);
    expect(problems.join("\n")).toMatch(/"9am"/);
    expect(problems.join("\n")).toMatch(/"everything"/);
  });

  it("sees registered commands as up to date when only Discord's extra fields differ", () => {
    const registered = COMMANDS.map((c) => ({
      ...c,
      id: "1",
      version: "2",
      options: c.options?.map((o) => ({ ...o, description_localizations: null })),
    }));
    expect(commandsSignature(registered)).toBe(commandsSignature(COMMANDS));
    expect(commandsSignature(COMMANDS.slice(1))).not.toBe(commandsSignature(COMMANDS));
  });
});

describe("linking everyone by name", () => {
  const member = (id: string, username: string, nick?: string, globalName?: string) =>
    toGuildMember({ nick, user: { id, username, global_name: globalName } })!;
  const row = (pageId: string, name: string, discordId = "") => ({
    pageId, name, notionUserIds: ["u"], discordId, discordName: "", linkNotes: "",
  });

  it("matches names loosely", () => {
    expect(nameKey("Adarsh Sheth | Uplift")).toBe("adarsh sheth");
    expect(nameKey("José  Núñez (A3M)")).toBe("jose nunez");
    expect(toGuildMember({ user: { id: "1", username: "bot", bot: true } })).toBeUndefined();
  });

  it("links unique matches and explains the rest", () => {
    const members = [
      member("1", "sam99", "Sam Lee | Uplift"),
      member("2", "alex.k", undefined, "Alex Kim"),
      member("3", "alexkim2", "alex kim"),
      member("4", "pat", "Pat Jones"),
      member("5", "jordan", "Jordan"),
      member("6", "stranger", "Somebody Else"),
    ];
    const plan = planLinks(
      [row("a", "Sam Lee"), row("b", "Alex Kim"), row("c", "Pat Jones", "4"), row("d", "Nobody Here"), row("e", "Jordan"), row("f", "Jordan"), row("g", "Gone", "99")],
      members,
    );
    const byRow = Object.fromEntries(plan.changes.map((c) => [c.entry.pageId, c]));
    expect(plan.changes[0].entry.pageId).toBe("a"); // new links come first
    expect(byRow.a).toMatchObject({ discordId: "1", discordName: "Sam Lee | Uplift", linkNotes: expect.stringMatching(/^Linked automatically/) });
    expect(byRow.b).toMatchObject({ discordId: "", discordName: "Alex Kim, alex kim", linkNotes: expect.stringMatching(/2 Discord members match.*@alex.k, 2.*@alexkim2, 3/) });
    expect(byRow.c).toMatchObject({ discordId: "4", discordName: "Pat Jones", linkNotes: "Linked." });
    expect(byRow.d.linkNotes).toMatch(/No Discord member has this name/);
    expect(byRow.e.linkNotes).toMatch(/matches 2 rows: Jordan, Jordan/);
    expect(byRow.g.linkNotes).toMatch(/isn't in the server anymore/);
    expect(plan.unlinked).toBe(4);
    expect(plan.unmatched.map((m) => m.id)).toEqual(["6"]);

    // Running it again changes nothing
    const after = [row("a", "Sam Lee"), row("c", "Pat Jones", "4")].map((r) => ({ ...r, ...byRow[r.pageId], entry: undefined }));
    expect(planLinks(after as any, members).changes).toEqual([]);
  });

  it("runs from /linkall and writes the Discord columns", async () => {
    fake.sources.roster["Discord Name"] = { type: "rich_text" };
    fake.sources.roster["Link Notes"] = { type: "rich_text" };
    fake.rows.roster = [rosterPage("r1", "Sam", "42"), rosterPage("r2", "Alex Kim", "", "u2")];
    guildMembers = [
      { nick: "Sam", user: { id: "42", username: "sam" } },
      { nick: null, user: { id: "77", username: "alexk", global_name: "Alex Kim" } },
      { user: { id: "88", username: "helper", bot: true } },
    ];
    await send({ type: 2, data: { name: "linkall" } });
    expect(Object.fromEntries(fake.updates())["pages/r2"]).toEqual({
      "Discord ID": { rich_text: [{ text: { content: "77" } }] },
      "Discord Name": { rich_text: [{ text: { content: "Alex Kim" } }] },
      "Link Notes": { rich_text: [{ text: { content: "Linked automatically: the Discord name matches." } }] },
    });
    expect(lastEdit().content).toMatch(/Linked 1 person by name/);
  });

  it("explains the Server Members Intent when Discord refuses the member list", async () => {
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://api.notion.com/")) return fake.handle(url, init);
      if (url.includes("/members?")) return new Response("Missing Access", { status: 403 });
      discordCalls.push({ method: init?.method ?? "GET", path: url, body: init?.body ? JSON.parse(init.body as string) : undefined });
      return Response.json({});
    });
    await send({ type: 2, data: { name: "linkall" } });
    expect(discordCalls.at(-1)!.body.content).toMatch(/Server Members Intent/);
  });
});

describe("Deep View", () => {
  const ctx = { waitUntil() {}, passThroughOnException() {} } as any;
  const call = async (route: string, auth?: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (auth) headers.Authorization = auth;
    const response = await worker.fetch(
      new Request(`https://bot.example/deep/api/${route}`, {
        method: body === undefined ? "GET" : "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
      ctx,
    );
    return { status: response.status, json: (await response.json()) as any };
  };

  it("signs private links that expire and can't be forged", async () => {
    const token = await makeLinkToken(env, "42", 1000);
    expect(await readLinkToken(env, token, 2000)).toBe("42");
    expect(await readLinkToken(env, token, 1000 + 61 * 60_000)).toBeUndefined();
    const [payload] = token.split(".");
    const forged = `${btoa(JSON.stringify({ u: "7", e: 9e15 })).replace(/=+$/, "")}.${token.split(".")[1]}`;
    expect(await readLinkToken(env, forged, 2000)).toBeUndefined();
    expect(await readLinkToken({ ...env, DISCORD_TOKEN: "other" }, token, 2000)).toBeUndefined();
    expect(payload).not.toContain("42"); // encoded, but not a secret; the signature is what matters
  });

  it("gives a private link from the dashboard, or launches the Activity", async () => {
    const original = settings.deepView;
    settings.deepView = "link";
    const reply = await send({ type: 3, data: { custom_id: "taskbot:deep" } });
    expect(reply.json.data.flags).toBe(64);
    const url: string = reply.json.data.components[0].components[0].url;
    expect(url).toMatch(/^https:\/\/bot\.example\/deep\/#t=/);
    expect(await readLinkToken(env, url.split("#t=")[1])).toBe("42");

    settings.deepView = "activity";
    try {
      expect((await send({ type: 3, data: { custom_id: "taskbot:deep" } })).json).toEqual({ type: 12 });
    } finally {
      settings.deepView = original;
    }
  });

  it("shows the board to whoever the link is for", async () => {
    const link = `Link ${await makeLinkToken(env, "42")}`;
    const { status, json } = await call("board", link);
    expect(status).toBe(200);
    expect(json.member.name).toBe("Sam");
    expect(json.sprint).toBe("Sprint 4");
    expect(json.statuses.main.map((s: any) => [s.id, s.isDone])).toEqual([["s1", false], ["s2", false], ["s3", true], ["s4", true]]);
    expect(json.tasks.map((t: any) => [t.id, t.late])).toEqual([["t-late", true], ["t-soon", false], ["t-none", false]]);
    expect(json.tasks[0].url).toBe("https://www.notion.so/tlate");

    expect((await call("board")).status).toBe(401);
    expect((await call("board", "Link nonsense")).json.error).toMatch(/expired/);
    const stranger = await call("board", `Link ${await makeLinkToken(env, "7")}`);
    expect(stranger.json.notLinked).toBe(true);
  });

  it("shows tasks from every sprint when asked", async () => {
    const link = `Link ${await makeLinkToken(env, "42")}`;
    const { json } = await call("board?scope=all", link);
    expect(json.scope).toBe("all");
    expect(json.tasks.length).toBeGreaterThanOrEqual(3);
    expect(json.tasks.find((t: any) => t.id === "t-late")).toMatchObject({ sprint: "Sprint 4", current: true });
    expect((await call("board", link)).json.scope).toBe("current");
  });

  it("changes only the member's own tasks, a few at a time", async () => {
    const link = `Link ${await makeLinkToken(env, "42")}`;
    const { json } = await call("set", link, { taskIds: ["t-late", "t-other"], statusId: "s3" });
    expect(json.changed).toEqual(["t-late"]);
    expect(json.problems[0]).toMatch(/isn't assigned to you/);
    expect(fake.updates().map(([p]) => p)).toEqual(["pages/t-late"]);
    const tooMany = await call("set", link, { taskIds: Array.from({ length: 16 }, (_, i) => `t${i}`), statusId: "s3" });
    expect(tooMany.status).toBe(400);
  });

  it("signs in through Discord when it runs as an Activity", async () => {
    expect((await call("token", undefined, { code: "good" })).json.error).toMatch(/DISCORD_CLIENT_SECRET/);
    env.DISCORD_CLIENT_SECRET = "secret";
    expect((await call("config")).json).toEqual({ clientId: "app" });
    expect((await call("token", undefined, { code: "bad" })).status).toBe(401);
    const { json } = await call("token", undefined, { code: "good" });
    expect(json.access_token).toBe("access");
    expect((await call("board", "Bearer access")).json.member.name).toBe("Sam");
    expect((await call("board", "Bearer wrong")).status).toBe(401);
  });

  it("lets only leads assign, by role or by the Notion checkbox", async () => {
    const link = `Link ${await makeLinkToken(env, "42")}`;
    const task = { tasks: [{ name: "x", people: [] }] };
    expect((await call("board", link)).json.isLead).toBe(false);
    for (const [route, body] of [["assign"], ["create", task], ["undo", { undo: "x" }]] as [string, unknown?][]) {
      expect((await call(route, link, body)).status).toBe(403);
    }
    expect(fake.created()).toEqual([]);

    guildMembers = [{ user: { id: "42" }, roles: ["100"] }];
    expect((await call("board", link)).json.isLead).toBe(true);
    guildMembers = [];
    fake.rows.roster[0].properties.Lead = { type: "checkbox", checkbox: true };
    expect((await call("board", link)).json.isLead).toBe(true);
  });

  it("puts the lead's own programs and people first", async () => {
    fake.rows.roster = [rosterPage("r1", "Sam", "42"), rosterPage("r2", "Alex", "43", "u2"), rosterPage("r3", "Priya", "44", "u3"), rosterPage("r4", "No Notion", "45", "")];
    guildMembers = [
      { user: { id: "42" }, roles: ["100", "101"] },
      { user: { id: "43" }, roles: ["102"] },
      { user: { id: "44" }, roles: ["101", "102"] },
    ];
    const { json } = await call("assign", `Link ${await makeLinkToken(env, "42")}`);
    expect(json.programs).toMatchObject([{ name: "Uplift", mine: true, board: "main" }, { name: "A3M", mine: false, board: "main" }]);
    expect(json.people.map((p: any) => [p.name, p.programs, p.mine])).toEqual([
      ["Alex", ["A3M"], false],
      ["Priya", ["Uplift", "A3M"], true],
      ["Sam", ["Uplift"], true],
    ]);
    expect(json.sprints).toEqual([{ id: "sprint-now", name: "Sprint 4", board: "main", current: true }]);
  });

  it("creates tasks, keeps going past bad ones, and undoes only its own", async () => {
    guildMembers = [{ user: { id: "42" }, roles: ["100"] }];
    const link = `Link ${await makeLinkToken(env, "42")}`;
    fake.refuse = (body) => body.properties.Name.title[0].text.content === "refused";
    const good = { name: "  Order   supplies ", people: ["r1", "r2"], program: "Uplift", sprintId: "sprint-now", deadline: "2026-01-08" };
    const { json } = await call("create", link, {
      tasks: [good, { ...good, name: " " }, { ...good, program: "Nope" }, { ...good, deadline: "2026-02-31" }, { ...good, people: ["r9"] }, { ...good, sprintId: "old" }, { ...good, name: "refused" }, { name: "Bare" }],
    });
    expect(json.created.map((c: any) => c.index)).toEqual([0, 7]);
    expect(json.problems.map((p: any) => p.index)).toEqual([1, 2, 3, 4, 5, 6]);
    const [first] = fake.created();
    expect(first).toEqual({
      Name: { title: [{ text: { content: "Order supplies" } }] },
      Assignee: { people: [{ id: "u1" }, { id: "u2" }] },
      Status: { status: { id: "s1" } },
      Sprint: { relation: [{ id: "sprint-now" }] },
      Program: { select: { name: "Uplift" } },
      Deadline: { date: { start: "2026-01-08" } },
      "Team Member": { relation: [{ id: "r1" }, { id: "r2" }] },
      "Assigned By": { rich_text: [{ text: { content: "Sam" } }] },
    });
    expect((await call("create", link, { tasks: Array(16).fill(good) })).status).toBe(400);

    // A board link is signed too, but not as an undo
    expect((await call("undo", link, { undo: link.slice(5) })).status).toBe(400);
    expect((await call("undo", link, { undo: `${json.undo}x` })).status).toBe(400);
    expect((await call("undo", link, { undo: json.undo })).json).toEqual({ removed: 2, failed: 0 });
    const trashed = fake.requests.filter((r) => r.body?.in_trash).map((r) => r.path);
    expect(trashed).toEqual(json.created.map((c: any) => `pages/${c.id}`));
  });

  describe("the Program tab", () => {
    const [LEADERSHIP, UPLIFT, A3M] = ["100", "101", "102"];
    const as = (...roles: string[]) => (guildMembers = [{ user: { id: "42" }, roles }]);
    let link: string;
    beforeEach(async () => {
      link = `Link ${await makeLinkToken(env, "42")}`;
      fake.rows.tasks = [
        taskPage("t-mine", "Mine"),
        taskPage("t-alex", "Alex's", { assignee: "u2", deadline: "2020-01-01" }),
        taskPage("t-a3m", "Other program", { assignee: "u9", program: "A3M" }),
        taskPage("t-done", "Finished", { status: "Done", completedOn: "2026-01-01" }),
      ];
    });
    const ids = (json: any) => json.tasks.map((t: any) => t.id);

    it("shows a lead everyone's tasks, in their own programs only", async () => {
      expect((await call("program", link)).status).toBe(403);
      expect((await call("edit", link, { taskIds: ["t-mine"], change: { statusId: "s2" } })).status).toBe(403);
      expect((await call("restore", link, { undo: "x" })).status).toBe(403);

      // Ticked as Lead in Notion, with one program from Discord
      fake.rows.roster[0].properties.Lead = { type: "checkbox", checkbox: true };
      as(UPLIFT);
      const { json } = await call("program", link);
      expect(json).toMatchObject({ programs: ["Uplift"], all: false, sprint: "Sprint 4" });
      expect(ids(json)).toEqual(["t-mine", "t-alex"]);
      expect(json.tasks[1]).toMatchObject({ people: [{ id: "r2", name: "Alex" }], late: true, done: false, sprint: "Sprint 4" });
      expect(ids((await call("program?finished=1", link)).json)).toEqual(["t-mine", "t-alex", "t-done"]);
      expect(ids((await call("program?finished=1&scope=all", link)).json)).toEqual(["t-mine", "t-alex"]); // finished too long ago

      as(UPLIFT, A3M);
      expect(ids((await call("program", link)).json)).toEqual(["t-mine", "t-alex", "t-a3m"]);
      as(); // No program at all
      expect((await call("program", link)).json).toMatchObject({ programs: [], tasks: [] });
    });

    it("shows every program, and tasks with none, to the roles that see everything", async () => {
      as(LEADERSHIP);
      const none = taskPage("t-none", "No program", { assignee: "u9" });
      (none.properties.Program as any).select = null;
      fake.rows.tasks.push(none);
      const { json } = await call("program", link);
      expect(json).toMatchObject({ programs: ["Uplift", "A3M"], all: true });
      expect(ids(json)).toEqual(["t-mine", "t-alex", "t-a3m", "t-none"]);
      expect(json.tasks[2].people).toEqual([{ id: null, name: "Unknown person" }]);
    });

    it("changes other people's tasks, but not another program's, and undoes it", async () => {
      fake.rows.roster[0].properties.Lead = { type: "checkbox", checkbox: true };
      as(UPLIFT);
      const { json } = await call("edit", link, { taskIds: ["t-alex", "t-a3m"], change: { statusId: "s3", deadline: "2030-01-08", owner: "r1", sprintId: null } });
      expect(json.changed).toEqual(["t-alex"]);
      expect(json.problems).toEqual(['"Other program" isn\'t in one of your programs.']);
      expect(fake.updates()).toEqual([
        ["pages/t-alex", {
          Status: { status: { id: "s3" } },
          "Completed On": { date: { start: expect.any(String) } },
          Deadline: { date: { start: "2030-01-08" } },
          Sprint: { relation: [] },
          Assignee: { people: [{ id: "u1" }] },
          "Team Member": { relation: [{ id: "r1" }] },
        }],
      ]);
      fake.requests = [];
      expect((await call("restore", link, { undo: link.slice(5) })).status).toBe(400);
      expect((await call("restore", link, { undo: json.undo })).json).toEqual({ restored: 1, failed: 0 });
      expect(fake.updates()).toEqual([
        ["pages/t-alex", {
          Status: { status: { id: "s1" } },
          "Completed On": { date: null },
          Deadline: { date: { start: "2020-01-01" } },
          Sprint: { relation: [{ id: "sprint-now" }] },
          Assignee: { people: [{ id: "u2" }] },
          "Team Member": { relation: [] },
        }],
      ]);
    });

    it("refuses changes that make no sense, and pages that aren't tasks", async () => {
      as(LEADERSHIP);
      for (const change of [{}, { statusId: "s9" }, { deadline: "2026-02-31" }, { sprintId: "old" }, { owner: "r9" }, { helpers: ["r9"] }]) {
        expect((await call("edit", link, { taskIds: ["t-mine"], change })).status).toBe(400);
      }
      expect((await call("edit", link, { taskIds: Array.from({ length: 16 }, (_, i) => `t${i}`), change: { statusId: "s2" } })).status).toBe(400);
      fake.rows.tasks.push({ ...taskPage("elsewhere", "Private"), parent: { data_source_id: "roster" } } as any);
      expect((await call("edit", link, { taskIds: ["elsewhere"], change: { statusId: "s2" } })).json.changed).toEqual([]);
      expect(fake.updates()).toEqual([]);
      // One person is responsible, so a new one replaces whoever was
      await call("edit", link, { taskIds: ["t-a3m"], change: { owner: "r2" } });
      expect(fake.updates()[0][1].Assignee).toEqual({ people: [{ id: "u2" }] });
    });
  });

  describe("a program with its own database", () => {
    const original = settings.programDatabases;
    let link: string;
    beforeEach(async () => {
      settings.programDatabases = [{ program: "VFD", database: VFD_DB }];
      link = `Link ${await makeLinkToken(env, "42")}`;
      fake.rows.tasks = [taskPage("t-main", "Main task")];
      fake.addVfd([
        vfdPage("v-own", "Wing report", { team: "SUAS", subteam: "Structures", subtasks: "1 of 2" }),
        vfdPage("v-help", "Someone's task", { re: "u2", helpers: ["u1", "u9"], supporting: ["Uplift"] }),
        vfdPage("v-other", "Not mine", { re: "u2", partOf: "Wing report", status: "For Review" }),
        vfdPage("v-next", "Next sprint", { sprints: ["vfd-next"] }),
        vfdPage("v-done", "Finished", { status: "Done", completedOn: "2026-01-01" }),
      ]);
    });
    afterEach(() => {
      settings.programDatabases = original;
    });
    const as = (...roles: string[]) => {
      fake.rows.roster[0].properties.Lead = { type: "checkbox", checkbox: true };
      guildMembers = [{ user: { id: "42" }, roles }];
    };
    const tasksOf = (json: any) => json.tasks.map((t: any) => t.id);

    it("carries on without a database it can't open, and says so", async () => {
      settings.programDatabases = [{ program: "VFD", database: "d".repeat(32) }];
      const { boards, unusable, programs } = await notion().schemas();
      expect(boards.map((b) => b.key)).toEqual(["main"]);
      expect(programs).toEqual(["Uplift", "A3M"]);
      expect(unusable).toEqual([{ program: "VFD", reason: expect.stringMatching(/can't see the VFD Tasks database/) }]);
      expect(tasksOf((await call("board", link)).json)).toEqual(["t-main"]);
    });

    it("finds the responsible person's column under any of its names", async () => {
      fake.sources.tasks.RO = fake.sources.tasks.Assignee;
      delete fake.sources.tasks.Assignee;
      fake.sources.tasks.Contributors = { type: "people" };
      const { boards } = await notion().schemas();
      expect(boards.map((b) => [b.tasks.assignee, b.tasks.contributors])).toEqual([["RO", "Contributors"], ["RE", "Contributors"]]);
    });

    it("mixes both databases on one board, with each one's own sprints and statuses", async () => {
      const { json } = await call("board", link);
      expect(tasksOf(json).sort()).toEqual(["t-main", "v-help", "v-own"]);
      expect(json.sprint).toBe("Sprint 4 & Winter break");
      expect(json.statuses.VFD.map((s: any) => s.name)).toEqual(["To Do", "In Progress", "Blocked", "For Review", "Done"]);
      const find = (id: string) => json.tasks.find((t: any) => t.id === id);
      expect(find("v-own")).toMatchObject({ program: "VFD", team: "SUAS", subteams: ["Structures"], subtasks: "1 of 2", board: "VFD", helping: false, current: true });
      expect(find("v-help")).toMatchObject({ helping: true });
      expect(tasksOf((await call("board?scope=all", link)).json)).toContain("v-next");
      // Someone with tasks in one place isn't told about the other's sprint
      fake.rows.vfd = [];
      expect((await call("board", link)).json.sprint).toBe("Sprint 4");
    });

    it("lets helpers see a task but not finish it, and matches statuses by name", async () => {
      const { json } = await call("set", link, { taskIds: ["t-main", "v-own", "v-help", "v-other"], statusId: "s3" });
      expect(json.changed).toEqual(["t-main", "v-own"]);
      expect(json.problems).toEqual([expect.stringMatching(/helping on "Someone's task"/), expect.stringMatching(/isn't assigned to you/)]);
      expect(fake.updates().map(([, p]) => p.Status)).toEqual([{ status: { id: "s3" } }, { status: { id: "v5" } }]);
      const blocked = await call("set", link, { taskIds: ["t-main"], statusId: "v3" });
      expect(blocked.json.problems[0]).toMatch(/can't have that status/);

      await send({ type: 3, data: { custom_id: "taskbot:view" } });
      const card = lastEdit();
      expect(cardTasks(card).map((t) => t.id).sort()).toEqual(["t-main", "v-own"]);
      expect(texts(card)).toMatch(/Someone's task[\s\S]*\*\*Helping\*\*/);
      expect(texts(card)).toMatch(/VFD SUAS  ·  Structures  ·  To Do  ·  1 of 2 subtasks done/);
      // Discord refuses a menu with no options
      fake.rows.tasks = [];
      fake.rows.vfd = [vfdPage("v-help", "Someone's task", { re: "u2", helpers: ["u1"] })];
      await send({ type: 3, data: { custom_id: "taskbot:view" } });
      expect(parts(lastEdit()).filter((c) => c.type === 3)).toEqual([]);
    });

    it("shows supported tasks to the other program's leads, to look at only", async () => {
      as("101"); // Uplift
      const { json } = await call("program", link);
      expect(json.sprint).toBe("Sprint 4");
      expect(json.tasks.map((t: any) => [t.id, t.viewOnly])).toEqual([["t-main", false], ["v-help", true]]);
      expect(json.tasks[1]).toMatchObject({ people: [{ id: "r2", name: "Alex" }], helpers: [{ id: "r1", name: "Sam" }, { id: null, name: "Unknown person" }], supports: ["Uplift"] });
      const edit = await call("edit", link, { taskIds: ["v-help", "v-other"], change: { statusId: "v5" } });
      expect(edit.json.changed).toEqual([]);

      as("100"); // Leadership sees everything, and For Review isn't finished
      expect(tasksOf((await call("program", link)).json)).toEqual(["t-main", "v-own", "v-help", "v-other"]);
      expect(tasksOf((await call("program?finished=1", link)).json)).toContain("v-done");
    });

    it("changes who is responsible and who helps, and undoes it", async () => {
      as("100");
      const { json } = await call("edit", link, { taskIds: ["v-help"], change: { owner: "r1" } });
      expect(fake.updates()).toEqual([
        ["pages/v-help", { RE: { people: [{ id: "u1" }] }, "Team Member": { relation: [{ id: "r1" }] }, Contributors: { people: [{ id: "u9" }] } }],
      ]);
      fake.requests = [];
      await call("restore", link, { undo: json.undo });
      expect(fake.updates()[0][1]).toEqual({ RE: { people: [{ id: "u2" }] }, "Team Member": { relation: [] }, Contributors: { people: [{ id: "u1" }, { id: "u9" }] } });
      fake.requests = [];
      await call("edit", link, { taskIds: ["v-own"], change: { helpers: ["r2"] } });
      expect(fake.updates()).toEqual([["pages/v-own", { Contributors: { people: [{ id: "u2" }] } }]]);

      const mixed = await call("edit", link, { taskIds: ["t-main", "v-own"], change: { statusId: "v3", sprintId: "vfd-next" } });
      expect(mixed.json.changed).toEqual(["v-own"]);
      expect(mixed.json.problems).toEqual(['"Main task" can\'t be Blocked: Uplift doesn\'t use that status.']);
    });

    it("creates tasks where the program keeps them, first person responsible", async () => {
      as("100");
      const task = { name: "New", people: ["r2", "r1"], program: "VFD/VPP", subteam: "Structures", sprintId: "vfd-now", deadline: "2030-01-08" };
      const { json } = await call("create", link, { tasks: [task, { ...task, program: "VFD/Nope" }, { ...task, sprintId: "sprint-now" }, { ...task, subteam: "Sales" }] });
      expect(json.problems[2].error).toMatch(/"Sales" isn't one of VFD's subteams/);
      expect(json.created.map((c: any) => c.index)).toEqual([0]);
      expect(json.problems[1].error).toMatch(/isn't one of VFD's sprints/);
      expect(fake.last("POST", "pages").parent.data_source_id).toBe("vfd");
      expect(fake.created()[0]).toEqual({
        Name: { title: [{ text: { content: "New" } }] },
        RE: { people: [{ id: "u2" }] },
        Contributors: { people: [{ id: "u1" }] },
        Team: { select: { name: "VPP" } },
        Subteam: { multi_select: [{ name: "Structures" }] },
        Status: { status: { id: "v1" } },
        Sprint: { relation: [{ id: "vfd-now" }] },
        Deadline: { date: { start: "2030-01-08" } },
        "Team Member": { relation: [{ id: "r2" }] },
        "Assigned By": { rich_text: [{ text: { content: "Sam" } }] },
      });
      const { json: options } = await call("assign", link);
      expect(options.programs[2]).toMatchObject({ name: "VFD", board: "VFD", teams: ["SUAS", "VPP"], owner: "RE" });
      expect(options.sprints.map((s: any) => s.id)).toEqual(["sprint-now", "vfd-now", "vfd-next", "vfd-old"]);
      expect(parseLine("Sand spar @alex #suas fri", [], ["VFD", "VFD/SUAS"], "2026-01-05")).toMatchObject({ program: "VFD/SUAS" });
      const { subteams } = options.programs[2];
      const tagged = (text: string) => parseLine(text, [], ["VFD", "VFD/SUAS"], "2026-01-05", subteams);
      expect(tagged("Solder ESCs #suas #a&p fri")).toMatchObject({ name: "Solder ESCs", program: "VFD/SUAS", subteam: "Avionics & Propulsion" });
      expect(tagged("Tune detector #AFS")?.subteam).toBe("Autonomous Flight Software");
      expect(tagged("Sand spar #struct")?.subteam).toBe("Structures");
      expect(tagged("Sand spar #av")).toMatchObject({ name: "Sand spar #av" });
      expect(programWith("Structures", "", options.programs)).toBe("VFD");
      expect(programWith("Structures", "VFD/SUAS", options.programs)).toBe("VFD/SUAS");
      expect(programWith(undefined, "Uplift", options.programs)).toBe("Uplift");
    });

    it("syncs both databases and briefs each on its own sprint", async () => {
      fake.rows.vfd = [vfdPage("v1", "Done in Notion", { status: "Done", re: "" }), vfdPage("v2", "Assigned", { re: "u2" })];
      fake.rows.tasks = [];
      expect(await sync(notion())).toEqual({ completed: 1, reopened: 0, linked: 1 });
      expect(fake.updates()).toEqual([
        ["pages/v1", { "Completed On": { date: { start: todayIn(TZ) } } }],
        ["pages/v2", { "Team Member": { relation: [{ id: "r2" }] } }],
      ]);
      const brief: Brief = { name: "VFD", programs: ["VFD"], channel: "", days: ["Monday"], time: "09:00" };
      const message = briefMessage(brief, await loadBriefData(notion(), [brief]), new Date(), TZ);
      expect(message.embeds[0].description).toBe("**Winter break** · 1 open · 0 late");
    });

    it("stays inside Cloudflare's 50 requests a run", async () => {
      as("100");
      const count = async (work: () => Promise<unknown>) => {
        env = { ...env }; // A new Worker, with nothing remembered
        let calls = 0;
        const real = fetch;
        vi.stubGlobal("fetch", (...args: Parameters<typeof fetch>) => (calls++, real(...args)));
        await work();
        vi.stubGlobal("fetch", real);
        return calls;
      };
      // Two programs with their own database, as in bot.config.ts
      settings.programDatabases = [{ program: "VFD", database: VFD_DB }, { program: "Evair", database: VFD_DB }];
      fake.onePage = true;
      const many = Array.from({ length: 40 }, (_, i) => taskPage(`m${i}`, `Task ${i}`, { status: "Done" }));
      fake.rows.tasks = many;
      const ids = many.map((t) => t.id);
      expect(await count(() => call("edit", link, { taskIds: ids.slice(0, 10), change: { statusId: "s1", owner: "r1", sprintId: "sprint-now" } }))).toBeLessThanOrEqual(48);
      expect(await count(() => call("set", link, { taskIds: ids.slice(0, 15), statusId: "s1" }))).toBeLessThanOrEqual(48);
      expect(await count(() => call("create", link, { tasks: Array(15).fill({ name: "x", program: "VFD" }) }))).toBeLessThanOrEqual(48);
      expect(await count(() => call("program?finished=1", link))).toBeLessThanOrEqual(48);
      expect(await count(() => onSchedule(env, new Date()))).toBeLessThanOrEqual(50);
    });
  });

  it("checks the leads setting", () => {
    expect(configProblems(settings)).toEqual([]);
    expect(configProblems({ ...settings, leads: { roles: "Leadership" as any } }).join()).toMatch(/leads\.roles/);
    expect(roleMatches(ROLES[0], ["leadership"])).toBe(true);
    expect(roleMatches(ROLES[0], ["100"])).toBe(true);
    expect(roleMatches({ id: "1", name: "Program\u00a0Lead" }, ["program lead"])).toBe(true);
    expect(programsOf([ROLES[1]], ["Uplift", "Business"], { Business: ["101"] })).toEqual(["Uplift", "Business"]);
  });

  it("checks the deepView setting", () => {
    expect(configProblems({ ...settings, deepView: "popup" as any }).join()).toMatch(/deepView/);
  });
});

describe("Reading a pasted list", () => {
  const today = "2026-12-22"; // a Tuesday
  const people = [
    { id: "a", name: "Alex Chen", programs: ["Uplift"], mine: true },
    { id: "b", name: "Alexandra Diaz", programs: [], mine: false },
    { id: "s1", name: "Sam Lee", programs: [], mine: false },
    { id: "s2", name: "Sam Ortiz", programs: [], mine: false },
    { id: "j", name: "José Núñez", programs: [], mine: false },
  ];
  const line = (text: string) => parseLine(text, people, ["Uplift", "A3M"], today);

  it("reads dates", () => {
    const dates = { today, tomorrow: "2026-12-23", fri: "2026-12-25", tuesday: today, mon: "2026-12-28", "jan 8": "2027-01-08", "December 30th": "2026-12-30", "1/8": "2027-01-08", "2027-02-01": "2027-02-01" };
    for (const [text, date] of Object.entries(dates)) expect(parseDate(text, today)).toBe(date);
    for (const text of ["feb 30", "13/1", "soon", ""]) expect(parseDate(text, today)).toBeUndefined();
  });

  it("finds people, a program and a date", () => {
    expect(line("- [ ] Order supplies @alex #uplift by fri")).toEqual({ name: "Order supplies", people: ["a"], program: "Uplift", deadline: "2026-12-25", notes: [] });
    expect(line("2. Call sponsor @Sam Lee, @jose jan 8")).toEqual({ name: "Call sponsor", people: ["s1", "j"], deadline: "2027-01-08", notes: [] });
    expect(line("@sam ortiz fix the jig")).toMatchObject({ name: "fix the jig", people: ["s2"] });
  });

  it("asks rather than guesses, and leaves ordinary words alone", () => {
    expect(line("Fix it @sam")).toMatchObject({ name: "Fix it", people: [], notes: ["More than one person matches @sam"] });
    expect(line("Fix it @zed fri")).toMatchObject({ name: "Fix it", deadline: "2026-12-25", notes: ["No one matches @zed"] });
    expect(line("Fix issue #12 on Friday's list")).toEqual({ name: "Fix issue #12 on Friday's list", people: [], notes: [] });
    expect(line("Email sam@tamu.edu")).toMatchObject({ name: "Email sam@tamu.edu", people: [] });
    expect(line("3D print brackets")).toMatchObject({ name: "3D print brackets" });
    expect(parseList("\n  \nOne\r\n* Two\n", people, [], today).map((l) => l.name)).toEqual(["One", "Two"]);
  });
});

describe("Adding tasks from a command", () => {
  const command = (name: string, options: object = {}) =>
    send({ type: 2, data: { name, options: Object.entries(options).map(([key, value]) => ({ name: key, value })) } });
  const submit = (values: Record<string, string>) =>
    send({ type: 5, data: { custom_id: "taskbot:bulkadd", components: Object.entries(values).map(([custom_id, value]) => ({ type: 18, component: { type: 4, custom_id, value } })) } });
  const lead = () => (guildMembers = [{ user: { id: "42" }, roles: ["100", "101"] }]);

  it("uses names and lengths Discord accepts", () => {
    for (const c of COMMANDS as any[]) {
      for (const { name, description } of [c, ...(c.options ?? [])]) {
        expect(name).toMatch(/^[a-z0-9]{1,32}$/);
        expect(description.length).toBeLessThanOrEqual(100);
      }
    }
    for (const row of bulkAddForm().components as any[]) {
      expect(row.label.length).toBeLessThanOrEqual(45);
      expect(row.description.length).toBeLessThanOrEqual(100);
      expect((row.component.placeholder ?? "").length).toBeLessThanOrEqual(100);
    }
  });

  it("explains itself from /howto, privately, with a link to the full guide", async () => {
    const run = async (permissions: string) =>
      (await send({ type: 2, member: { user: { id: "42" }, permissions }, data: { name: "howto" } })).json as any;
    const { type, data } = await run("0");
    expect(type).toBe(4);
    expect(data.flags).toBe((1 << 15) | 64);
    const all = JSON.stringify(data.components);
    const words = [...all.matchAll(/"content":"(.*?)"[,}]/g)].map((m) => m[1]).join("");
    expect(words).toMatch(/deepview.*quickadd/);
    expect(words.length).toBeLessThanOrEqual(4000);
    expect(all).toContain('"url":"https://bot.example/howto/"');
    // Every link to a heading must match one in the guide
    const slug = (title: string) => title.toLowerCase().replace(/[^a-z0-9 ]+/g, "").replace(/ +/g, "-");
    const headings = [...readFileSync("docs/howto.md", "utf8").matchAll(/^### (.+)/gm)].map((m) => slug(m[1]));
    const links = [...JSON.stringify(await run("32")).matchAll(/howto\/#([\w-]+)/g)].map((m) => m[1]);
    expect(links).toHaveLength(3);
    for (const id of links) expect(headings).toContain(id);
    expect(words).not.toMatch(/linkall/);
    expect(JSON.stringify(await run("32"))).toMatch(/linkall/);
  });

  it("covers every command in the guide", () => {
    const guide = readFileSync("docs/howto.md", "utf8");
    // Each of these headings is a tab, and the page opens on the second
    expect(guide.match(/^## .+/gm)).toEqual(["## Initial setup", "## Regular workflow", "## Additional features", "## Automations"]);
    for (const { name } of COMMANDS) expect(guide).toContain(`| \`/${name}\` |`);
  });

  it("opens Deep View from /deepview", async () => {
    const original = settings.deepView;
    settings.deepView = "activity";
    expect((await command("deepview")).json).toEqual({ type: 12 });
    settings.deepView = original;
  });

  it("adds one task, for leads only, and undoes it", async () => {
    await command("quickadd", { task: "Order supplies" });
    expect(lastEdit().content).toMatch(/Only leads/);
    lead();
    await command("quickadd", { task: "Order [x](supplies)", person: "r2", deadline: "2030-01-08" });
    expect(fake.created()).toHaveLength(1);
    expect(fake.created()[0]).toMatchObject({ Program: { select: { name: "Uplift" } }, Assignee: { people: [{ id: "u2" }] }, Deadline: { date: { start: "2030-01-08" } } });
    const made = lastEdit();
    await command("quickadd", { task: "y", deadline: "whenever" });
    expect(lastEdit().content).toMatch(/can't read "whenever"/);
    expect(fake.created()).toHaveLength(1);

    const undo = made.components[0].components[0].custom_id;
    await send({ type: 3, message: made, data: { custom_id: undo } });
    expect(fake.requests.filter((r) => r.body?.in_trash)).toHaveLength(1);
    expect(lastEdit()).toMatchObject({ content: expect.stringMatching(/Removed 1 task/), components: [] });
    await send({ type: 3, message: made, data: { custom_id: "taskbot:undo:1000" } });
    expect(fake.requests.filter((r) => r.body?.in_trash)).toHaveLength(1);
  });

  it("suggests people to leads only", async () => {
    const suggest = async (roles: string[]) =>
      (await send({ type: 4, member: { user: { id: "42" }, roles }, data: { name: "quickadd", options: [{ name: "person", value: "al", focused: true }] } })).json as any;
    expect((await suggest([])).data.choices).toEqual([]);
    expect((await suggest(["100"])).data.choices).toEqual([{ name: "Alex", value: "r2" }]);
  });

  it("adds a list, and gives it back when it can't", async () => {
    expect((await command("bulkadd")).json).toMatchObject({ type: 9, data: { custom_id: "taskbot:bulkadd" } });
    await submit({ list: "One @alex", deadline: "", program: "" });
    expect(lastEdit().content).toMatch(/Only leads[\s\S]*One @alex/);
    lead();
    await submit({ list: "One @alex 2030-01-08\nTwo #A3M\nThree @nobody", deadline: "2030-02-01", program: "" });
    expect(fake.created().map((p) => [p.Name.title[0].text.content, p.Program.select.name, p.Deadline.date.start])).toEqual([
      ["One", "Uplift", "2030-01-08"],
      ["Two", "A3M", "2030-02-01"],
    ]);
    expect(lastEdit().embeds[1].description).toMatch(/Three: No one matches @nobody/);
    // Discord refuses a longer message, and by then the tasks exist
    await submit({ list: `${"_*".repeat(90)} @alex 2030-01-08\n`.repeat(15) });
    expect(lastEdit().embeds[0].title).toBe("Created 15 tasks");
    expect(lastEdit().embeds[0].description.length).toBeLessThanOrEqual(4096);
    fake.requests = [];
    await submit({ list: "x\n".repeat(16) });
    expect(lastEdit().content).toMatch(/16 tasks/);
    expect(fake.created()).toHaveLength(0);
  });
});
