/**
 * Slash command definitions. Setup registers them in your server, and the Worker
 * re-registers them by itself within 15 minutes of an update that changes them.
 */

import { ADMIN_PERMISSION } from "./discord.ts";

const person = (name: string, description: string) => ({ type: 3, name, description, required: false, autocomplete: true });

// Discord only allows lowercase names, so no camelCase
export const COMMANDS = [
  { name: "howto", description: "How to use the task bot, with every command explained" },
  { name: "deepview", description: "Open your task board" },
  {
    // Everyone sees these two, but only leads can use them: see src/assign.ts
    name: "quickadd",
    description: "Leads: add one task",
    options: [
      { type: 3, name: "task", description: "What needs doing", required: true },
      person("person", "The RE, who is responsible for it. People in your programs are listed first"),
      { type: 3, name: "deadline", description: "Like fri, tomorrow, jan 8 or 1/8", required: false },
      person("program", "Or a team, like SUAS. Default: your own program, if you lead just one"),
      person("subteam", "Like Structures or Sensor Fusion"),
      person("person2", "Someone who's helping"),
      person("person3", "Someone who's helping"),
    ],
  },
  { name: "bulkadd", description: "Leads: add several tasks at once, one per line" },
  {
    name: "deploydashboard",
    description: "Post the task dashboard in this channel",
    default_member_permissions: ADMIN_PERMISSION,
  },
  {
    name: "linkmember",
    description: "Connect a Discord member to their row in the Discord ID database",
    default_member_permissions: ADMIN_PERMISSION,
    options: [
      { type: 6, name: "member", description: "The Discord member", required: true },
      {
        type: 3,
        name: "person",
        description: "Their name in the Discord ID database",
        required: true,
        autocomplete: true,
      },
    ],
  },
  {
    name: "linkall",
    description: "Link everyone whose Discord name matches their name in the Discord ID database",
    default_member_permissions: ADMIN_PERMISSION,
  },
  {
    name: "previewbrief",
    description: "See a weekly brief now, privately, or post it to its channel",
    default_member_permissions: ADMIN_PERMISSION,
    options: [
      { type: 3, name: "brief", description: "Which brief, from bot.config.ts", required: true, autocomplete: true },
      { type: 5, name: "post", description: "Also post it to the brief's channel now", required: false },
    ],
  },
];

/** What Discord needs to match for the registered commands to be up to date. */
export function commandsSignature(commands: any[]): string {
  return JSON.stringify(
    [...commands]
      .map((c) => [
        c.name,
        c.description,
        c.default_member_permissions ?? null,
        (c.options ?? []).map((o: any) => [o.type, o.name, o.description, !!o.required, !!o.autocomplete]),
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
}
