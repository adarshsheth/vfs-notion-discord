/** /howto: a short guide in Discord, with a button to the full one (docs/howto.md, published at /howto/). */

import { DEEP_BUTTON } from "./dashboard.ts";
import { IS_COMPONENTS_V2 } from "./discord.ts";

export const HOWTO_PATH = "/howto/";
const BLUE = 0x3b82f6;
const RED = 0xe5484d;

export function howtoCard(origin: string, isAdmin: boolean) {
  const guide = origin + HOWTO_PATH;
  const text = (content: string) => ({ type: 10, content });
  const line = { type: 14, divider: true, spacing: 1 };
  const link = (label: string, url: string) => ({ type: 2, style: 5, label, url });
  // Text with a link button beside it
  const section = (content: string, label: string, hash: string) => ({
    type: 9,
    components: [text(content)],
    accessory: link(label, guide + hash),
  });
  return {
    flags: IS_COMPONENTS_V2,
    components: [
      {
        type: 17,
        accent_color: BLUE,
        components: [
          text("## How to use the task bot\nSee and update your Notion tasks from Discord."),
          line,
          text("### 1\ufe0f\u20e3 Open your board\nType `/deepview`, or press **Deep View** below."),
          text("### 2\ufe0f\u20e3 Start a task\nSet its status to **In Progress**."),
          text("### 3\ufe0f\u20e3 Finish it\nTick it, then press **Mark done**."),
          text("### 4\ufe0f\u20e3 Check other sprints\nPress **All sprints** when a sprint ends."),
          line,
          {
            type: 1,
            components: [
              { type: 2, style: 1, custom_id: DEEP_BUTTON, label: "Deep View" },
              link("Open the full guide", guide),
            ],
          },
        ],
      },
      {
        type: 17,
        accent_color: RED,
        components: [
          section(
            "**Not linked yet?** Ask a VFS officer to link you.\n**Task missing?** Try **All sprints** first.",
            "Fix a problem",
            "#6-troubleshooting",
          ),
        ],
      },
      {
        type: 17,
        components: [
          section(
            "### For leads\n" +
              "- **Program** tab in `/deepview`: everyone's tasks in your programs\n" +
              "- **Assign** tab: create several tasks\n" +
              "- `/quickadd`: one task\n" +
              "- `/bulkadd`: up to 15, one per line, like `Order supplies @alex #uplift fri`\n" +
              "-# You can undo changes and new tasks for 10 minutes.",
            "How to assign",
            "#7-for-leads-assign-tasks",
          ),
          ...(isAdmin
            ? [
                line,
                section(
                  "### For admins\n" +
                    "- `/linkall`: link everyone whose names match\n" +
                    "- `/linkmember`: link one person by hand\n" +
                    "- `/deploydashboard`: post the task dashboard here\n" +
                    "- `/previewbrief`: see a weekly brief, or post it now",
                  "Linking help",
                  "#when-linking-doesnt-work",
                ),
              ]
            : []),
        ],
      },
    ],
  };
}
