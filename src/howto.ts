/** /howto: a short guide in Discord, with a button to the full one (docs/howto.md, published at /howto/). */

import { DEEP_BUTTON } from "./dashboard.ts";
import { IS_COMPONENTS_V2 } from "./discord.ts";

export const HOWTO_PATH = "/howto/";
const BLURPLE = 0x5865f2;

export function howtoCard(origin: string, isAdmin: boolean) {
  const text = (content: string) => ({ type: 10, content });
  const line = { type: 14, divider: true, spacing: 1 };
  return {
    flags: IS_COMPONENTS_V2,
    components: [
      {
        type: 17,
        accent_color: BLURPLE,
        components: [
          text(
            "### How to use the task bot\n" +
              "Your tasks live in Notion. The bot lets you see and update them from Discord, and every change is saved in Notion straight away.",
          ),
          { ...line, spacing: 2 },
          text(
            "**Your tasks**\n" +
              "`/deepview` opens your task board. Tick a task and press **Mark done**, or change its status on the row. " +
              "Switch to **All sprints** to see tasks outside the current sprint.\n" +
              "**Legacy View**, on the task dashboard, shows the same tasks as a Discord message with a **Done** button on each.",
          ),
          line,
          text(
            "**Assigning tasks, for leads**\n" +
              "The **Assign** tab in `/deepview` is best for several tasks. You check them all before pressing **Create**.\n" +
              "`/quickadd` adds one task.\n" +
              "`/bulkadd` adds up to 15 from a list, one per line, like `Order supplies @alex #uplift fri`.\n" +
              "Each of these has an **Undo** that works for 10 minutes.",
          ),
          ...(isAdmin
            ? [
                line,
                text(
                  "**For admins**\n" +
                    "`/linkall` connects everyone whose Discord and Notion names match.\n" +
                    "`/linkmember` connects one person by hand.\n" +
                    "`/deploydashboard` posts the task dashboard in this channel.\n" +
                    "`/previewbrief` shows a weekly brief, or posts it now.",
                ),
              ]
            : []),
          line,
          text("**Not linked yet, or something's missing?** Ask a VFS officer to link you. The full guide covers other problems."),
          {
            type: 1,
            components: [
              { type: 2, style: 5, label: "Open the full guide", url: `${origin}${HOWTO_PATH}` },
              { type: 2, style: 2, custom_id: DEEP_BUTTON, label: "Deep View" },
            ],
          },
        ],
      },
    ],
  };
}
