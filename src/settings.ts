/** The shape of bot.config.ts, and checks that it's filled in correctly. */

import { isTimezone } from "./config.ts";

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
export type Day = (typeof DAYS)[number];

export const SECTIONS = ["late", "dueSoon", "people", "finished"] as const;
export type Section = (typeof SECTIONS)[number];

export interface Brief {
  name: string;
  programs?: string[];
  channel: string;
  days: Day[];
  time: string;
  show?: Section[];
  lookAheadDays?: number;
  lookBackDays?: number;
  pingPeople?: boolean;
}

export interface PropertyNames {
  tasks: {
    status: string;
    assignee: string;
    sprint: string;
    program: string;
    deadline: string;
    completedOn: string;
    /** Optional: the Assign tab writes the lead's name here */
    assignedBy?: string;
  };
  discordIds: {
    notionUser: string;
    discordId: string;
    /** Optional: /linkall writes each person's Discord name here */
    discordName?: string;
    /** Optional: /linkall explains here how each row was matched, or why it wasn't */
    linkNotes?: string;
    /** Optional checkbox: tick it to let someone assign tasks */
    lead?: string;
  };
}

export interface Leads {
  /** Discord roles, by name or ID, whose members can assign tasks */
  roles: string[];
  /** Discord roles, by name or ID, that put someone in a program. Default: the role with the program's name. */
  programRoles?: Record<string, string[]>;
  /** Discord roles, by name or ID, that see every program in Deep View's Program tab. Must also be able to lead. */
  allPrograms?: string[];
}

export const DEEP_VIEW_MODES = ["link", "activity"] as const;
export type DeepViewMode = (typeof DEEP_VIEW_MODES)[number];

export interface BotConfig {
  timezone: string;
  /** What the dashboard's Deep View button opens. Default "link". */
  deepView?: DeepViewMode;
  /** Who can assign tasks in Deep View, besides people ticked as Lead in Notion. */
  leads?: Leads;
  notion: PropertyNames;
  briefs: Brief[];
}

export const DEFAULT_NAMES: PropertyNames = {
  tasks: {
    status: "Status",
    assignee: "Assignee",
    sprint: "Sprint",
    program: "Program",
    deadline: "Deadline",
    completedOn: "Completed On",
    assignedBy: "Assigned By",
  },
  discordIds: { notionUser: "Notion User", discordId: "Discord ID", discordName: "Discord Name", linkNotes: "Link Notes", lead: "Lead" },
};

/** Minutes after midnight, or undefined if it isn't "HH:MM". */
export function parseTime(time: string): number | undefined {
  const match = time.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return undefined;
  const [hours, minutes] = [Number(match[1]), Number(match[2])];
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : undefined;
}

/** Problems with bot.config.ts that don't need Notion or Discord to spot. */
export function configProblems(config: BotConfig): string[] {
  const problems: string[] = [];
  if (!isTimezone(config.timezone)) {
    problems.push(`timezone "${config.timezone}" isn't a Region/City timezone, e.g. America/Chicago.`);
  }
  if (config.deepView !== undefined && !DEEP_VIEW_MODES.includes(config.deepView)) {
    problems.push(`deepView should be "link" or "activity", not "${config.deepView}".`);
  }
  const roleLists: [string, unknown][] = config.leads
    ? [["roles", config.leads.roles], ["allPrograms", config.leads.allPrograms ?? []], ...Object.entries(config.leads.programRoles ?? {}).map(([p, r]): [string, unknown] => [`programRoles.${p}`, r])]
    : [];
  for (const [key, roles] of roleLists) {
    if (!Array.isArray(roles) || roles.some((r) => typeof r !== "string" || !r.trim())) {
      problems.push(`leads.${key} should be a list of Discord role names or IDs in quotes, e.g. ["Leadership"].`);
    }
  }
  const names = new Set<string>();
  for (const brief of config.briefs) {
    const where = `Brief "${brief.name}"`;
    if (!brief.name?.trim()) problems.push("A brief has no name.");
    else if (names.has(brief.name.toLowerCase())) problems.push(`${where} appears twice. Give each brief its own name.`);
    names.add(brief.name?.toLowerCase());
    if (brief.channel && !/^\d{17,20}$/.test(brief.channel)) {
      problems.push(`${where}: channel should be a channel ID, a long number. See the notes in bot.config.ts.`);
    }
    if (!brief.days?.length) problems.push(`${where}: days is empty.`);
    for (const day of brief.days ?? []) {
      if (!DAYS.includes(day)) problems.push(`${where}: "${day}" isn't a day. Use Monday, Tuesday, …`);
    }
    if (parseTime(brief.time ?? "") === undefined) problems.push(`${where}: time "${brief.time}" should be like "09:00" or "17:30".`);
    for (const section of brief.show ?? []) {
      if (!SECTIONS.includes(section)) problems.push(`${where}: show has "${section}", which should be one of ${SECTIONS.join(", ")}.`);
    }
    for (const key of ["lookAheadDays", "lookBackDays"] as const) {
      const value = brief[key];
      if (value !== undefined && !(Number.isInteger(value) && value >= 1 && value <= 60)) {
        problems.push(`${where}: ${key} should be a whole number of days from 1 to 60.`);
      }
    }
  }
  return problems;
}
