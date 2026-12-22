/**
 * /link_all: link everyone whose Discord name matches their name in the Discord ID
 * database, and explain in that database every row it couldn't link.
 */

import { UserError } from "./config.ts";
import type { Env } from "./config.ts";
import { discord, DiscordError } from "./discord.ts";
import { escapeMarkdown } from "./dashboard.ts";
import type { Notion, RosterEntry } from "./notion.ts";

/** Each run changes at most this many rows, to stay inside Cloudflare's 50 requests a run. */
export const MAX_WRITES = 35;

export interface GuildMember {
  id: string;
  /** The name people see in the server: nickname, else display name, else username */
  shown: string;
  username: string;
  /** Every name to try matching on */
  names: string[];
}

export function toGuildMember(member: any): GuildMember | undefined {
  const user = member?.user;
  if (!user || user.bot) return undefined;
  const names: string[] = [member.nick, user.global_name, user.username].filter(Boolean);
  return { id: user.id, shown: names[0], username: user.username, names };
}

/**
 * Lower case, no accents or punctuation, and tags like "(Uplift)" or "| Uplift" removed,
 * so "Adarsh Sheth | Uplift" matches "Adarsh Sheth".
 */
export function nameKey(name: string): string {
  return name
    .split("|")[0]
    .replace(/[([{].*?[)\]}]/g, " ")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export interface RowState {
  discordId: string;
  discordName: string;
  linkNotes: string;
}

export interface Change extends RowState {
  entry: RosterEntry;
}

export interface LinkPlan {
  /** Rows whose Discord columns should change, new links first */
  changes: Change[];
  /** Rows still without a Discord ID once the plan is done */
  unlinked: number;
  /** Discord members that no row matches or links to */
  unmatched: GuildMember[];
}

const who = (m: GuildMember) => (m.shown === m.username ? `${m.shown} (${m.id})` : `${m.shown} (@${m.username}, ${m.id})`);

/** Work out what every row's Discord columns should say. Changes nothing. */
export function planLinks(entries: RosterEntry[], members: GuildMember[], trackNotes = true): LinkPlan {
  const byId = new Map(members.map((m) => [m.id, m]));
  const linkedTo = new Map(entries.filter((e) => e.discordId).map((e) => [e.discordId, e]));
  const memberKeys = new Map(members.map((m) => [m.id, new Set(m.names.map(nameKey).filter(Boolean))]));
  const matchesOf = (entry: RosterEntry) => {
    const key = nameKey(entry.name);
    return key ? members.filter((m) => memberKeys.get(m.id)!.has(key)) : [];
  };
  const matches = new Map(entries.map((e) => [e.pageId, matchesOf(e)]));
  // Unlinked rows each member matches, to catch two rows with the same name
  const rowsFor = new Map<string, RosterEntry[]>();
  for (const entry of entries) {
    if (entry.discordId) continue;
    for (const m of matches.get(entry.pageId)!) rowsFor.set(m.id, [...(rowsFor.get(m.id) ?? []), entry]);
  }

  const states = entries.map((entry): [RosterEntry, RowState] => {
    const found = matches.get(entry.pageId)!;
    if (entry.discordId) {
      const member = byId.get(entry.discordId);
      if (!member) {
        return [entry, { discordId: entry.discordId, discordName: entry.discordName, linkNotes: "Linked, but this Discord ID isn't in the server anymore." }];
      }
      const notes = found.includes(member)
        ? entry.linkNotes.startsWith("Linked automatically") ? entry.linkNotes : "Linked."
        : "Linked by hand with /link_member. Their Discord name doesn't match this row's name.";
      return [entry, { discordId: member.id, discordName: member.shown, linkNotes: notes }];
    }
    const free = found.filter((m) => !linkedTo.has(m.id));
    const taken = found.filter((m) => linkedTo.has(m.id));
    if (!found.length) {
      return [entry, { discordId: "", discordName: "", linkNotes: "No Discord member has this name. Use /link_member, or make their server nickname match." }];
    }
    if (free.length > 1) {
      return [entry, {
        discordId: "",
        discordName: free.map((m) => m.shown).join(", "),
        linkNotes: `${free.length} Discord members match: ${free.map(who).join("; ")}. Use /link_member to pick the right one.`,
      }];
    }
    if (free.length === 1) {
      const member = free[0];
      const rows = rowsFor.get(member.id)!;
      if (rows.length > 1) {
        return [entry, {
          discordId: "",
          discordName: member.shown,
          linkNotes: `${who(member)} matches ${rows.length} rows: ${rows.map((r) => r.name).join(", ")}. Use /link_member to pick the right one.`,
        }];
      }
      const extra = taken.length ? ` Also matches ${taken.map(who).join("; ")}, who is linked to another row.` : "";
      return [entry, { discordId: member.id, discordName: member.shown, linkNotes: `Linked automatically: the Discord name matches.${extra}` }];
    }
    const others = taken.map((m) => `${who(m)}, who is linked to ${linkedTo.get(m.id)!.name}`).join("; ");
    return [entry, { discordId: "", discordName: taken.map((m) => m.shown).join(", "), linkNotes: `Matches ${others}. Use /link_member if that's wrong.` }];
  });

  const differs = (entry: RosterEntry, state: RowState) =>
    entry.discordId !== state.discordId ||
    (trackNotes && (entry.discordName !== state.discordName || entry.linkNotes !== state.linkNotes));
  const changes = states
    .filter(([entry, state]) => differs(entry, state))
    .map(([entry, state]) => ({ entry, ...state }))
    // New links first, so a capped run does the useful part
    .sort((a, b) => Number(!a.discordId || !!a.entry.discordId) - Number(!b.discordId || !!b.entry.discordId));
  const used = new Set(states.map(([, s]) => s.discordId).filter(Boolean));
  const matched = new Set([...matches.values()].flat().map((m) => m.id));
  return {
    changes,
    unlinked: states.filter(([, s]) => !s.discordId).length,
    unmatched: members.filter((m) => !used.has(m.id) && !matched.has(m.id)),
  };
}

/** Everyone in the server except bots. Needs the Server Members Intent. */
export async function guildMembers(env: Env): Promise<GuildMember[]> {
  const members: GuildMember[] = [];
  let after = "0";
  for (;;) {
    let page: any[];
    try {
      page = await discord("GET", `/guilds/${env.DISCORD_GUILD_ID}/members?limit=1000&after=${after}`, undefined, env.DISCORD_TOKEN);
    } catch (error) {
      if (error instanceof DiscordError && error.status === 403) {
        throw new UserError(
          "I can't see the server's member list. In the Discord Developer Portal, open the bot's app, go to **Bot**, " +
            "turn on **Server Members Intent**, save, then run this again.",
        );
      }
      throw error;
    }
    for (const raw of page) {
      const member = toGuildMember(raw);
      if (member) members.push(member);
    }
    if (page.length < 1000) return members;
    after = page.at(-1).user.id;
  }
}

/** Link a batch of rows. Returns the message for the admin and whether there's more to do. */
export async function linkAll(env: Env, notion: Notion): Promise<{ content: string; more: boolean }> {
  const members = await guildMembers(env);
  const { roster } = await notion.schemas();
  const entries = await notion.roster();
  const trackNotes = !!(roster.discordName && roster.linkNotes);
  const plan = planLinks(entries, members, trackNotes);
  const batch = plan.changes.slice(0, MAX_WRITES);
  for (const change of batch) {
    await notion.updateRosterRow(change.entry.pageId, change);
  }
  const linked = batch.filter((c) => c.discordId && !c.entry.discordId).length;
  const left = plan.changes.length - batch.length;
  const lines = [`**Linked ${linked} ${linked === 1 ? "person" : "people"} by name.**`];
  if (left) lines.push(`${left} more rows to update. Click **Continue**.`);
  if (plan.unlinked) {
    lines.push(
      `${plan.unlinked} rows still have no Discord ID.` +
        (trackNotes ? " Their **Link Notes** column in the Discord ID database says why." : ""),
    );
  }
  if (plan.unmatched.length) {
    const names = plan.unmatched.slice(0, 15).map((m) => escapeMarkdown(m.shown)).join(", ");
    const rest = plan.unmatched.length > 15 ? `, and ${plan.unmatched.length - 15} more` : "";
    lines.push(`${plan.unmatched.length} Discord members match no row: ${names}${rest}.`);
  }
  if (!trackNotes) {
    lines.push("Add **Discord Name** and **Link Notes** Text columns to the Discord ID database to see why rows didn't match.");
  }
  return { content: lines.join("\n"), more: left > 0 };
}
