import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import settings from "../bot.config.ts";
import { addDays, briefMessage, dueBriefs, loadBriefData } from "../src/brief.ts";
import { parseNotionId, todayIn, type Env } from "../src/config.ts";
import { configProblems, type Brief } from "../src/settings.ts";
import { tasksEmbed } from "../src/dashboard.ts";
import { COMMANDS, commandsSignature } from "../src/commands.ts";
import worker, { onSchedule } from "../src/index.ts";
import { Notion, isLate, type Task } from "../src/notion.ts";
import { sync } from "../src/sync.ts";
import { findWorkerUrl, ownershipMessage, parseWhoami, subdomainSignupLink } from "../scripts/setup.ts";
import { FakeNotion, ROSTER_DB, TASKS_DB, taskPage } from "./fakes.ts";

const TZ = settings.timezone;
let fake: FakeNotion;
let discordCalls: { method: string; path: string; body: any }[];
let env: Env;
let keys: CryptoKeyPair;

beforeEach(async () => {
  fake = new FakeNotion();
  discordCalls = [];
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

describe("Discord requests", () => {
  it("answers Discord's ping and rejects unsigned requests", async () => {
    expect((await send({ type: 1 })).json).toEqual({ type: 1 });
    expect((await send({ type: 1 }, false)).status).toBe(401);
  });

  it("ignores other servers", async () => {
    const { json } = await send({ type: 3, guild_id: "elsewhere", data: { custom_id: "taskbot:view" } });
    expect((json as any).data.content).toMatch(/only works in its own server/);
  });

  it("shows a member their tasks, then updates one", async () => {
    const first = await send({ type: 3, data: { custom_id: "taskbot:view" } });
    expect(first.json).toEqual({ type: 5, data: { flags: 64 } });
    const list = lastEdit();
    expect(list.embeds[0].description).toMatch(/Late \(one\)/);
    expect(list.embeds[0].description).toMatch(/🚨 Late/);
    expect(list.embeds[0].description).toMatch(/Uplift · To Do/);
    expect(list.embeds[0].description).not.toMatch(/Someone else/);
    const options = list.components[0].components[0].options.map((o: any) => o.value);
    expect(options).toEqual(["t-late", "t-soon", "t-none"]);

    await send({ type: 3, data: { custom_id: "taskbot:task", values: ["t-late"] } });
    const statusMenu = lastEdit().components[1].components[0];
    expect(statusMenu.custom_id).toBe("taskbot:status:t-late");
    expect(statusMenu.options.find((o: any) => o.value === "s1").description).toBe("Current status");

    await send({
      type: 3,
      data: { custom_id: "taskbot:status:t-late", values: ["s3"] },
      message: { components: [{ components: [{ custom_id: "taskbot:task", options: [{ value: "t-late", label: "Late [one]" }] }] }] },
    });
    const [path, props] = fake.updates()[0];
    expect(path).toBe("pages/t-late");
    expect(props.Status).toEqual({ status: { id: "s3" } });
    expect(props["Completed On"].date.start).toBe(todayIn(TZ));
    expect(lastEdit().embeds[0].fields[0].value).toMatch(/is now Done/);
  });

  it("won't change someone else's task", async () => {
    await send({ type: 3, data: { custom_id: "taskbot:status:t-other", values: ["s3"] } });
    expect(fake.updates()).toEqual([]);
    expect(discordCalls.at(-1)!.body.content).toMatch(/isn't assigned to you/);
  });

  it("tells unlinked members what to do", async () => {
    await send({ type: 3, member: { user: { id: "7" } }, data: { custom_id: "taskbot:view" } });
    expect(lastEdit().content).toMatch(/\/link_member/);
  });

  it("explains setup problems instead of failing silently", async () => {
    delete fake.sources.tasks.Sprint;
    await send({ type: 3, data: { custom_id: "taskbot:view" } });
    expect(lastEdit().content).toMatch(/Turn on sprints/);
  });

  it("posts the dashboard and links members", async () => {
    await send({ type: 2, channel_id: "c1", data: { name: "deploy_dashboard" } });
    const post = discordCalls.find((c) => c.path === "/channels/c1/messages")!;
    expect(post.body.components[0].components[0].custom_id).toBe("taskbot:view");

    const auto = await send({ type: 4, data: { name: "link_member", options: [{ name: "person", value: "", focused: true }] } });
    expect((auto.json as any).data.choices.map((c: any) => c.name)).toEqual(["Alex", "Sam (already linked)"]);

    await send({ type: 2, data: { name: "link_member", options: [{ name: "member", value: "42" }, { name: "person", value: "r2" }] } });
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
    expect(tasksEmbed(member, tasks, new Date(), TZ).description).toMatch(/no current sprint/);
  });

  it("finds a current sprint by dates when there's no sprint status", async () => {
    fake.sources.sprints = { Dates: { type: "date" } };
    fake.rows.sprints = [
      { id: "old", properties: { Dates: { date: { start: "2020-01-01", end: "2020-01-14" } } } },
      { id: "now", properties: { Dates: { date: { start: "2020-01-01", end: "2999-01-01" } } } },
    ];
    expect(await notion().currentSprintIds()).toEqual(["now"]);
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
    });
    expect(isLate(due("2026-01-05"), now, TZ)).toBe(false);
    expect(isLate(due("2026-01-04"), now, TZ)).toBe(true);
  });

  it("names every missing property", async () => {
    delete fake.sources.tasks.Assignee;
    delete fake.sources.tasks.Sprint;
    await expect(notion().schemas()).rejects.toThrow(/Assignee.*Sprint/);
  });

  it("keeps a long task list inside Discord's limits", async () => {
    fake.rows.tasks = Array.from({ length: 60 }, (_, i) => taskPage(`t${i}`, "*_".repeat(150), { deadline: "2020-01-01" }));
    const n = notion();
    const member = (await n.findMember("42"))!;
    const embed = tasksEmbed(member, await n.openTasks(member), new Date(), TZ, "x".repeat(2000));
    const size = embed.title.length + embed.description.length + embed.footer.text.length + 6 + 1000;
    expect(embed.description.length).toBeLessThanOrEqual(4096);
    expect(size).toBeLessThanOrEqual(6000);
    expect(embed.footer.text).toMatch(/more in Notion/);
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

  it("only lets admins see the commands", () => {
    expect(COMMANDS.every((c) => c.default_member_permissions === "32")).toBe(true);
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
      const command = (options: object[]) => send({ type: 2, data: { name: "preview_brief", options } });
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
