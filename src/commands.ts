/**
 * Slash command definitions. Setup registers them in your server, and the Worker
 * re-registers them by itself within 15 minutes of an update that changes them.
 */

import { ADMIN_PERMISSION } from "./discord.ts";

export const COMMANDS = [
  {
    name: "deploy_dashboard",
    description: "Post the task dashboard in this channel",
    default_member_permissions: ADMIN_PERMISSION,
  },
  {
    name: "link_member",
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
    name: "link_all",
    description: "Link everyone whose Discord name matches their name in the Discord ID database",
    default_member_permissions: ADMIN_PERMISSION,
  },
  {
    name: "preview_brief",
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
