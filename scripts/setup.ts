/**
 * npm run setup: asks for two tokens, finds everything else, deploys to Cloudflare and
 * connects Discord to it. Safe to run again any time, e.g. to change a token.
 * npm run check: tests the saved settings without changing anything.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { COMMANDS } from "../src/commands.ts";
import settings from "../bot.config.ts";
import { ENV_KEYS, missingSettings, OPTIONAL_KEYS, parseNotionId, SetupError } from "../src/config.ts";
import type { Env } from "../src/config.ts";
import { API, discord, DiscordError, inviteUrl } from "../src/discord.ts";
import { findProperty, Notion, NotionError } from "../src/notion.ts";
import type { Schemas } from "../src/notion.ts";
import { roleMatches } from "../src/assign.ts";
import { configProblems } from "../src/settings.ts";

const ENV_FILE = ".env";
type Settings = Partial<Env> & { WORKER_URL?: string; CLOUDFLARE_ACCOUNT_ID?: string };
const LOCAL_KEYS = ["WORKER_URL", "CLOUDFLARE_ACCOUNT_ID"] as const;

// --- Small helpers -------------------------------------------------------------

function ask(question: string, hidden = false): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) {
    const write = (rl as any)._writeToOutput.bind(rl);
    (rl as any)._writeToOutput = (text: string) => write(text.startsWith(question) ? text : "");
  }
  return new Promise((resolve) =>
    rl.question(question, (answer) => {
      if (hidden) process.stdout.write("\n");
      rl.close();
      resolve(answer.trim());
    }),
  );
}

async function askSecret(label: string, current?: string): Promise<string> {
  const hint = current ? " (Enter keeps the saved one)" : "";
  for (;;) {
    const answer = (await ask(`  ${label}${hint}, hidden as you paste: `, true)) || current;
    if (answer) return answer;
  }
}

async function choose(label: string, options: [string, string][], current?: string): Promise<string> {
  if (options.length === 1) {
    console.log(`  Found the ${label}: ${options[0][1]}`);
    return options[0][0];
  }
  console.log(`  Which ${label}?`);
  options.forEach(([value, name], i) => console.log(`    ${i + 1}. ${name}${value === current ? " (current)" : ""}`));
  for (;;) {
    const n = Number(await ask("  Number: "));
    if (n >= 1 && n <= options.length) return options[n - 1][0];
  }
}

function load(): Settings {
  if (!existsSync(ENV_FILE)) return {};
  const settings: Record<string, string> = {};
  for (const line of readFileSync(ENV_FILE, "utf8").split(/\r?\n/)) {
    const match = line.match(/^([A-Z_]+)=(.*)$/);
    if (match) settings[match[1]] = match[2].trim();
  }
  return settings;
}

function save(settings: Settings): void {
  const lines = [
    "# Written by npm run setup. Never commit this file or post it anywhere.",
    "# Keep a copy in the team's password manager.",
    ...[...ENV_KEYS, ...OPTIONAL_KEYS, ...LOCAL_KEYS].map((key) => `${key}=${settings[key] ?? ""}`),
  ];
  writeFileSync(ENV_FILE, lines.join("\n") + "\n");
}

const stripColors = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");

// One command string rather than an args array: Windows needs a shell to run npx, and
// Node warns about passing args alongside a shell. Every arg here is fixed by this script.
function wranglerOptions(s: Settings) {
  return {
    shell: true,
    env: {
      ...process.env,
      WRANGLER_HIDE_BANNER: "true",
      ...(s.CLOUDFLARE_ACCOUNT_ID ? { CLOUDFLARE_ACCOUNT_ID: s.CLOUDFLARE_ACCOUNT_ID } : {}),
    },
  };
}

/** Runs wrangler. With input, its output is captured instead of shown. */
function wrangler(s: Settings, args: string[], input?: string): { ok: boolean; output: string } {
  const result = spawnSync(`npx wrangler ${args.join(" ")}`, {
    ...wranglerOptions(s),
    input,
    stdio: [input === undefined ? "inherit" : "pipe", input === undefined ? "inherit" : "pipe", "inherit"],
    encoding: "utf8",
  });
  return { ok: result.status === 0, output: stripColors(result.stdout ?? "") };
}

/**
 * Runs wrangler, showing its output as it comes and also returning it. Wrangler can't ask
 * questions this way, because its output isn't a terminal, so it uses its defaults.
 */
function wranglerShown(s: Settings, args: string[]): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(`npx wrangler ${args.join(" ")}`, { ...wranglerOptions(s), stdio: ["inherit", "pipe", "pipe"] });
    let output = "";
    for (const [from, to] of [[child.stdout!, process.stdout], [child.stderr!, process.stderr]] as const) {
      from.setEncoding("utf8");
      from.on("data", (chunk: string) => {
        output += chunk;
        to.write(chunk);
      });
    }
    child.on("close", (code) => resolve({ ok: code === 0, output: stripColors(output) }));
  });
}

/**
 * A new Cloudflare account has no workers.dev subdomain until someone opens Workers & Pages
 * in the dashboard. Wrangler's own onboarding link is a 404, so point at that page instead.
 */
export function subdomainSignupLink(output: string): string | undefined {
  if (!/register a workers\.dev subdomain/i.test(output)) return undefined;
  const account = output.match(/dash\.cloudflare\.com\/([0-9a-f]{32})\//)?.[1];
  return `https://dash.cloudflare.com/${account ?? "?to=/:account"}/workers-and-pages`;
}

/** Who wrangler is logged in as, from `wrangler whoami`. */
export function parseWhoami(output: string): { email?: string; accounts: [string, string][] } | undefined {
  if (!output.includes("You are logged in")) return undefined;
  const email = output.match(/associated with the email (\S+?)\.?\s*$/m)?.[1];
  const accounts = [...output.matchAll(/│\s*(.+?)\s*│\s*([0-9a-f]{32})\s*│/g)].map(
    (m) => [m[2], m[1]] as [string, string],
  );
  return { email, accounts };
}

export function findWorkerUrl(output: string): string | undefined {
  return output.match(/https:\/\/[\w.-]+\.workers\.dev/)?.[0];
}

// --- Discord ---------------------------------------------------------------------

export function ownershipMessage(app: any): string {
  const team = app.team;
  if (!team) {
    return (
      "  ⚠️  This bot belongs to one person's Discord account, so it could be lost with that\n" +
      "     account. Move it to a Team: General Information > Transfer App to Team."
    );
  }
  const managers = team.members.filter(
    (m: any) =>
      m.membership_state === 2 && (m.user.id === team.owner_user_id || ["admin", "developer"].includes(m.role)),
  );
  if (managers.length < 2) {
    return (
      `  ⚠️  Only one person in the Team "${team.name}" can manage this bot.\n` +
      "     Add a second Admin so it survives either of them leaving."
    );
  }
  return `  ✅ Owned by the Team "${team.name}", with ${managers.length} people able to manage it.`;
}

async function getApp(token: string): Promise<any> {
  try {
    return await discord("GET", "/applications/@me", undefined, token);
  } catch (error) {
    if (error instanceof DiscordError && error.status === 401) {
      throw new SetupError("Discord rejected that token. Use Bot > Reset Token and copy the new one.");
    }
    throw error;
  }
}

async function setupDiscord(s: Settings): Promise<void> {
  console.log("\n1/3  Discord");
  let app: any;
  for (;;) {
    s.DISCORD_TOKEN = await askSecret("Bot token", s.DISCORD_TOKEN);
    try {
      app = await getApp(s.DISCORD_TOKEN);
      break;
    } catch (error) {
      if (!(error instanceof SetupError)) throw error;
      console.log(`  ❌ ${error.message}`);
      s.DISCORD_TOKEN = "";
    }
  }
  s.DISCORD_APPLICATION_ID = app.id;
  s.DISCORD_PUBLIC_KEY = app.verify_key;
  console.log(`  ✅ Connected to ${app.name}`);
  console.log(ownershipMessage(app));

  let guilds: any[];
  for (;;) {
    guilds = await discord("GET", "/users/@me/guilds", undefined, s.DISCORD_TOKEN);
    if (guilds.length) break;
    console.log(`\n  Open this link and add the bot to your server:\n  ${inviteUrl(app.id)}\n`);
    await ask("  Press Enter once it's in the server. ");
  }
  s.DISCORD_GUILD_ID = await choose("server", guilds.map((g) => [g.id, g.name]), s.DISCORD_GUILD_ID);

  console.log("\n  Optional: Deep View inside Discord, as an Activity, needs the app's client secret.");
  console.log("  It's under OAuth2 > Client Secret > Reset Secret. You can skip this and add it later.");
  const hint = s.DISCORD_CLIENT_SECRET ? "Enter keeps the saved one" : "Enter skips it";
  const secret = await ask(`  Client secret (${hint}), hidden as you paste: `, true);
  if (secret) s.DISCORD_CLIENT_SECRET = secret;
}

/** True if Discord accepts this client secret. */
async function clientSecretWorks(applicationId: string, secret: string): Promise<boolean> {
  const response = await fetch(`${API}/oauth2/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(`${applicationId}:${secret}`).toString("base64")}`,
    },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "identify" }),
  });
  return response.ok;
}

// --- Notion ----------------------------------------------------------------------

const looksLikeTasks = (props: any) =>
  !!findProperty(props, "status", ["Status"]) && !!findProperty(props, "people", ["Assignee", "Assignees"]);
const looksLikeRoster = (props: any) =>
  !!findProperty(props, "people", ["Notion User"]) && !!findProperty(props, "rich_text", ["Discord ID"], false);

async function sharedDatabases(notion: Notion): Promise<any[]> {
  const sources: any[] = [];
  let cursor: string | undefined;
  do {
    const result = await notion.request("POST", "search", {
      filter: { property: "object", value: "data_source" },
      ...(cursor ? { start_cursor: cursor } : {}),
    });
    sources.push(...result.results);
    cursor = result.has_more ? result.next_cursor : undefined;
  } while (cursor);
  return sources;
}

async function pickDatabase(notion: Notion, label: string, matches: (props: any) => boolean, current?: string) {
  for (;;) {
    const sources = await sharedDatabases(notion);
    const options = new Map<string, string>();
    for (const source of sources) {
      if (!matches(source.properties)) continue;
      const name = (source.title ?? []).map((t: any) => t.plain_text).join("") || "Untitled";
      options.set(source.parent.database_id.replace(/-/g, ""), name);
    }
    if (options.size) return choose(`${label} database`, [...options], current);
    console.log(
      `  Couldn't find the ${label} database. Check it's listed under the connection's\n` +
        "  Content access tab and has the properties listed in README.md.",
    );
    const answer = await ask(`  Fix that and press Enter to look again, or paste the ${label} database link: `);
    if (answer) {
      try {
        return parseNotionId(answer);
      } catch (error) {
        console.log(`  ❌ ${(error as Error).message}`);
      }
    }
  }
}

async function setupNotion(s: Settings): Promise<void> {
  console.log("\n2/3  Notion");
  for (;;) {
    s.NOTION_TOKEN = await askSecret("Connection API token", s.NOTION_TOKEN);
    const notion = new Notion({ NOTION_TOKEN: s.NOTION_TOKEN, NOTION_TASKS_DB_ID: "0".repeat(32), NOTION_ROSTER_DB_ID: "0".repeat(32) });
    try {
      s.NOTION_TASKS_DB_ID = await pickDatabase(notion, "Tasks", looksLikeTasks, s.NOTION_TASKS_DB_ID);
      s.NOTION_ROSTER_DB_ID = await pickDatabase(notion, "Discord ID", looksLikeRoster, s.NOTION_ROSTER_DB_ID);
      return;
    } catch (error) {
      if (!(error instanceof NotionError && error.status === 401)) throw error;
      console.log("  ❌ Notion rejected that token.");
      s.NOTION_TOKEN = "";
    }
  }
}

// --- Cloudflare --------------------------------------------------------------------

async function cloudflareLogin(s: Settings): Promise<void> {
  console.log("  Log in to the team's Cloudflare account in the browser window that opens.");
  if (!wrangler(s, ["login"]).ok) throw new SetupError("Cloudflare login didn't finish. Run npm run setup again.");
}

async function setupCloudflare(s: Settings): Promise<void> {
  console.log("\n3/3  Cloudflare");
  for (;;) {
    const login = parseWhoami(wrangler({}, ["whoami"], "").output);
    if (!login) {
      await cloudflareLogin(s);
      continue;
    }
    const who = login.email ?? "an API token";
    const answer = await ask(`  Logged in to Cloudflare as ${who}. Deploy there? Use the team's account. (Y/n): `);
    if (/^n/i.test(answer)) {
      wrangler({}, ["logout"]);
      await cloudflareLogin(s);
      continue;
    }
    if (login.accounts.length) {
      s.CLOUDFLARE_ACCOUNT_ID = await choose("Cloudflare account", login.accounts, s.CLOUDFLARE_ACCOUNT_ID);
    }
    break;
  }
  save(s);

  let deploy: { ok: boolean; output: string };
  for (;;) {
    console.log("  Deploying the Worker…");
    deploy = await wranglerShown(s, ["deploy"]);
    if (deploy.ok) break;
    const link = subdomainSignupLink(deploy.output);
    if (!link) throw new SetupError("Deploying to Cloudflare failed. The reason is printed above.");
    console.log(
      "\n  This Cloudflare account needs a workers.dev subdomain first. It's a one-time step.\n" +
        `  Open ${link}\n` +
        "  logged in as the team account. Cloudflare sets one up when the page opens: it's under\n" +
        "  Account details > Subdomain. If it asks you to choose one, use the team's name.\n",
    );
    await ask("  Press Enter once it's registered. ");
  }
  const found = findWorkerUrl(deploy.output);
  if (found) {
    s.WORKER_URL = found;
    console.log(`  ✅ The Worker is at ${found}`);
  } else {
    for (;;) {
      const answer = await ask("  Paste the https://….workers.dev address printed above: ");
      if (/^https:\/\/[^\s/]+\.workers\.dev\/?$/.test(answer)) {
        s.WORKER_URL = answer.replace(/\/$/, "");
        break;
      }
      console.log("  ❌ That doesn't look like a workers.dev address.");
    }
  }
  save(s);

  console.log("  Saving settings as Cloudflare secrets…");
  const secrets = Object.fromEntries(
    [...ENV_KEYS, ...OPTIONAL_KEYS].filter((key) => s[key]).map((key) => [key, s[key]]),
  );
  if (!wrangler(s, ["secret", "bulk"], JSON.stringify(secrets)).ok) {
    throw new SetupError("Saving the secrets failed. The reason is printed above.");
  }

  console.log("  Registering the slash commands…");
  await discord(
    "PUT",
    `/applications/${s.DISCORD_APPLICATION_ID}/guilds/${s.DISCORD_GUILD_ID}/commands`,
    COMMANDS,
    s.DISCORD_TOKEN,
  );

  console.log("  Pointing Discord at the Worker…");
  // Discord tests the address before accepting it. Secrets take a moment to apply, and a
  // brand new workers.dev subdomain can take a minute or two to start working.
  for (let attempt = 1; ; attempt++) {
    try {
      await discord("PATCH", "/applications/@me", { interactions_endpoint_url: s.WORKER_URL }, s.DISCORD_TOKEN);
      break;
    } catch (error) {
      if (attempt >= 24) {
        throw new SetupError(
          `Discord couldn't reach the Worker at ${s.WORKER_URL}. Open it in a browser: it should say ` +
            `"Task bot is running". Details: ${(error as Error).message}`,
        );
      }
      if (attempt === 2) console.log("  Waiting for the Worker's address to start working. This can take up to 2 minutes…");
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
  console.log("  ✅ Discord is connected to the Worker");
}

// --- Check -------------------------------------------------------------------------

async function check(s: Settings): Promise<void> {
  const problems = configProblems(settings);
  if (problems.length) {
    throw new SetupError(`Fix bot.config.ts first:\n${problems.map((p) => `     • ${p}`).join("\n")}`);
  }
  console.log(`  ✅ bot.config.ts: timezone ${settings.timezone}, ${settings.briefs.length} brief(s)`);
  const missing = missingSettings(s);
  if (missing.length) throw new SetupError(`Missing from .env: ${missing.join(", ")}. Run npm run setup.`);
  const env = s as Env;
  const app = await getApp(env.DISCORD_TOKEN);
  console.log(`  ✅ Discord: ${app.name}`);
  console.log(ownershipMessage(app));
  if (s.WORKER_URL && app.interactions_endpoint_url !== s.WORKER_URL) {
    console.log("  ⚠️  Discord isn't pointed at this Worker. Run npm run setup again.");
  }
  const guilds: any[] = await discord("GET", "/users/@me/guilds", undefined, env.DISCORD_TOKEN);
  if (!guilds.some((g) => g.id === env.DISCORD_GUILD_ID)) {
    throw new SetupError(`The bot isn't in your server. Add it: ${inviteUrl(app.id)}`);
  }

  const notion = new Notion(env);
  const schemas = await notion.schemas();
  console.log("  ✅ Notion: Tasks, Discord ID and Sprints databases look right");
  const sprints = await notion.currentSprints();
  for (const board of schemas.boards) {
    const { tasks } = board;
    const label = board.program ? `${board.program} Tasks` : "Tasks";
    if (board.program) console.log(`  ✅ ${board.program} has its own Tasks and Sprints databases, and the bot can use them`);
    if (!tasks.deadline) console.log(`  ℹ️  ${label} has no "Deadline" date, so due dates won't be shown.`);
    if (!tasks.completedOn) console.log(`  ℹ️  ${label} has no "Completed On" date, so none will be recorded.`);
    if (!tasks.contributors) console.log(`  ℹ️  ${label} has no "Contributors" Person column, so everyone on a task shares "${tasks.assignee}".`);
    if (!tasks.assignedBy) console.log(`  ℹ️  ${label} has no "Assigned By" Text column, so new tasks won't say who assigned them.`);
    if (!board.teamMember) console.log(`  ℹ️  ${label} has no relation to the Discord ID database, so its tasks don't count towards On-Time Rate.`);
    const current = sprints.filter((s) => s.board === board.key).map((s) => s.name);
    console.log(current.length ? `  ✅ ${label}, current sprint: ${current.join(", ")}` : `  ⚠️  ${label}: no sprint includes today, so nothing shows under This sprint.`);
  }
  for (const { program, reason } of schemas.unusable) console.log(`  ⚠️  ${program}'s own database isn't used yet. ${reason}`);
  const unlinked = (await notion.roster()).filter((e) => !e.discordId).map((e) => e.name);
  if (unlinked.length) {
    const names = unlinked.length > 10 ? `${unlinked.slice(0, 10).join(", ")} and ${unlinked.length - 10} more` : unlinked.join(", ");
    console.log(`  ℹ️  ${unlinked.length} not linked to Discord yet. Use /linkall or /linkmember: ${names}`);
  }
  if (!schemas.roster.discordName || !schemas.roster.linkNotes) {
    console.log('  ℹ️  The Discord ID database has no "Discord Name" and "Link Notes" Text columns, so /linkall can\'t explain mismatches.');
  }
  try {
    await discord("GET", `/guilds/${env.DISCORD_GUILD_ID}/members?limit=1`, undefined, env.DISCORD_TOKEN);
    console.log("  ✅ The bot can read the member list, so /linkall works");
  } catch (error) {
    if (!(error instanceof DiscordError)) throw error;
    console.log("  ℹ️  /linkall needs Server Members Intent: Developer Portal > your app > Bot > turn it on > Save.");
  }
  await checkBriefs(env, schemas.programs);
  await checkLeads(env, schemas);

  const mode = settings.deepView ?? "link";
  if (!env.DISCORD_CLIENT_SECRET) {
    console.log(
      mode === "activity"
        ? "  ⚠️  deepView is \"activity\" but there's no client secret, so Deep View can't sign anyone in. Run npm run setup."
        : "  ℹ️  Deep View opens as a private link. To also run it as an Activity, add the client secret with npm run setup.",
    );
  } else if (!(await clientSecretWorks(env.DISCORD_APPLICATION_ID, env.DISCORD_CLIENT_SECRET))) {
    console.log("  ⚠️  Discord rejected the client secret. Reset it under OAuth2 > Client Secret, then run npm run setup.");
  } else {
    console.log(`  ✅ Deep View: opens as ${mode === "activity" ? "a Discord Activity" : "a private link"}, and the client secret works`);
  }
}

/** The lead roles in bot.config.ts exist in Discord, and the optional Notion columns are there. */
async function checkLeads(env: Env, schemas: Schemas): Promise<void> {
  const roles: { id: string; name: string }[] = await discord("GET", `/guilds/${env.DISCORD_GUILD_ID}/roles`, undefined, env.DISCORD_TOKEN);
  const { roles: wanted = [], programRoles = {}, allPrograms = [] } = settings.leads ?? {};
  const missing = [...wanted, ...Object.values(programRoles).flat(), ...allPrograms].filter((w) => !roles.some((role) => roleMatches(role, [w])));
  if (missing.length) console.log(`  ⚠️  leads in bot.config.ts names Discord roles that don't exist: ${missing.join(", ")}`);
  else console.log(`  ✅ Leads: ${wanted.length ? `anyone with the role ${wanted.join(" or ")}` : "no Discord roles set"}`);
  const strangers = Object.keys(programRoles).filter((p) => !schemas.programs.includes(p));
  if (strangers.length) console.log(`  ⚠️  leads.programRoles has programs that aren't in Notion: ${strangers.join(", ")}`);
  if (!schemas.roster.lead) console.log('  ℹ️  The Discord ID database has no "Lead" Checkbox column, so only Discord roles make someone a lead.');
}

/** Each brief's programs exist in Notion, and its channel is in the bot's server. */
async function checkBriefs(env: Env, programs: string[]): Promise<void> {
  const known = new Set(programs.map((p) => p.toLowerCase()));
  for (const brief of settings.briefs) {
    const label = `Brief "${brief.name}"`;
    const unknown = (brief.programs ?? []).filter((p) => !known.has(p.toLowerCase()));
    if (unknown.length) {
      console.log(
        `  ⚠️  ${label}: Notion has no Program called ${unknown.map((p) => `"${p}"`).join(", ")}. ` +
          `The options are: ${programs.join(", ") || "none"}.`,
      );
    }
    if (!brief.channel) {
      console.log(`  ℹ️  ${label} is off: it has no channel in bot.config.ts yet.`);
      continue;
    }
    try {
      const channel = await discord("GET", `/channels/${brief.channel}`, undefined, env.DISCORD_TOKEN);
      if (channel.guild_id !== env.DISCORD_GUILD_ID) {
        console.log(`  ⚠️  ${label}: channel ${brief.channel} is in a different server.`);
      } else {
        console.log(`  ✅ ${label}: posts in #${channel.name}, ${brief.days.join(", ")} at ${brief.time}`);
      }
    } catch (error) {
      if (!(error instanceof DiscordError)) throw error;
      console.log(`  ⚠️  ${label}: the bot can't see channel ${brief.channel}. Check the ID, and give the bot View Channel there.`);
    }
  }
}

// --- Main --------------------------------------------------------------------------

async function main(): Promise<void> {
  const settings = load();
  if (process.argv[2] === "check") {
    await check(settings);
    return;
  }
  console.log("Task bot setup. README.md shows where to find each token.");
  await setupDiscord(settings);
  save(settings);
  await setupNotion(settings);
  save(settings);
  console.log("\n  Checking Notion and bot.config.ts…");
  try {
    await check(settings);
  } catch (error) {
    if (!(error instanceof SetupError)) throw error;
    console.log(`  ⚠️  ${error.message}\n  You can fix this later; carrying on.`);
  }
  await setupCloudflare(settings);
  console.log(
    "\nDone. In Discord, run /linkall (or /linkmember for each person), then /deploydashboard." +
      "\nTry a weekly brief with /previewbrief.",
  );
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(`\n❌ ${error instanceof SetupError ? error.message : (error?.stack ?? error)}`);
    process.exit(1);
  });
}
