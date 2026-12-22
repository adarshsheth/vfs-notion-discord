/**
 * Secret settings. In Cloudflare they're secrets; locally they live in .env.
 * Everything that isn't secret is in bot.config.ts.
 */

export interface Env {
  DISCORD_TOKEN: string;
  DISCORD_PUBLIC_KEY: string;
  DISCORD_APPLICATION_ID: string;
  DISCORD_GUILD_ID: string;
  NOTION_TOKEN: string;
  NOTION_TASKS_DB_ID: string;
  NOTION_ROSTER_DB_ID: string;
  /** Only for Deep View as a Discord Activity: the app's OAuth2 client secret */
  DISCORD_CLIENT_SECRET?: string;
}

export const ENV_KEYS = [
  "DISCORD_TOKEN",
  "DISCORD_PUBLIC_KEY",
  "DISCORD_APPLICATION_ID",
  "DISCORD_GUILD_ID",
  "NOTION_TOKEN",
  "NOTION_TASKS_DB_ID",
  "NOTION_ROSTER_DB_ID",
] as const satisfies readonly (keyof Env)[];

/** Secret settings the bot works without. */
export const OPTIONAL_KEYS = ["DISCORD_CLIENT_SECRET"] as const satisfies readonly (keyof Env)[];

/** A problem the person using the bot can fix. The message is shown to them as is. */
export class UserError extends Error {}

/** A problem with how the bot is set up. */
export class SetupError extends UserError {}

export function missingSettings(env: Partial<Env>): string[] {
  return ENV_KEYS.filter((key) => !env[key]?.trim());
}

/** Accept a database ID or a whole Notion link. */
export function parseNotionId(value: string): string {
  const path = value.trim().split(/[?#]/)[0].replace(/-/g, "").replace(/\/$/, "");
  const match = path.match(/([0-9a-f]{32})$/i);
  if (!match) throw new SetupError(`"${value}" isn't a Notion database link or ID.`);
  return match[1].toLowerCase();
}

export function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return value.includes("/") || value === "UTC";
  } catch {
    return false;
  }
}

/** Today's date as YYYY-MM-DD in the team's timezone. */
export function todayIn(timezone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}
