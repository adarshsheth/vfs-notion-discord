/** Handles every click and command Discord sends to the Worker. */

import settings from "../bot.config.ts";
import { briefMessage, findBrief, loadBriefData, postBrief } from "./brief.ts";
import { UserError } from "./config.ts";
import type { Env } from "./config.ts";
import { dashboardMessage, escapeMarkdown, linkText, PICK_STATUS, PICK_TASK, REFRESH, shorten, taskComponents, tasksEmbed, VIEW_BUTTON } from "./dashboard.ts";
import { discord, DiscordError, EPHEMERAL, InteractionType, ResponseType } from "./discord.ts";
import { Notion, NotionError } from "./notion.ts";

type Interaction = any;
interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

const NO_MENTIONS = { parse: [] };

export function json(data: unknown): Response {
  return Response.json(data);
}

function privateReply(content: string): Response {
  return json({ type: ResponseType.Message, data: { content, flags: EPHEMERAL, allowed_mentions: NO_MENTIONS } });
}

// One Notion client per Worker instance, so database layouts are cached between clicks
let shared: { env: Env; notion: Notion } | undefined;
export function notionFor(env: Env): Notion {
  if (shared?.env !== env) shared = { env, notion: new Notion(env) };
  return shared.notion;
}

function editOriginal(env: Env, interaction: Interaction, message: unknown) {
  return discord("PATCH", `/webhooks/${env.DISCORD_APPLICATION_ID}/${interaction.token}/messages/@original`, {
    allowed_mentions: NO_MENTIONS,
    ...(message as object),
  });
}

function followUp(env: Env, interaction: Interaction, content: string) {
  return discord("POST", `/webhooks/${env.DISCORD_APPLICATION_ID}/${interaction.token}`, {
    content,
    flags: EPHEMERAL,
    allowed_mentions: NO_MENTIONS,
  });
}

export function errorMessage(error: unknown): string {
  if (error instanceof UserError) return error.message;
  if (error instanceof NotionError) {
    return "Notion refused that request. Try again, and tell a server admin if it keeps happening.";
  }
  return "Something went wrong. Try again in a minute.";
}

/**
 * Discord wants an answer within 3 seconds, so reply "thinking…" straight away and do the
 * Notion work afterwards. On failure, tell the member and log the details.
 */
function later(
  env: Env,
  ctx: Context,
  interaction: Interaction,
  replacesMessage: boolean,
  work: () => Promise<unknown>,
): void {
  ctx.waitUntil(
    work().catch(async (error) => {
      console.error("Interaction failed", error);
      notionFor(env).forgetSchemas();
      const message = `⚠️ ${errorMessage(error)}`;
      try {
        if (replacesMessage) await editOriginal(env, interaction, { content: message, embeds: [], components: [] });
        else await followUp(env, interaction, message);
      } catch (reportError) {
        console.error("Couldn't report the error to Discord", reportError);
      }
    }),
  );
}

/** The member's private task list, ready to send. */
export async function myTasks(env: Env, discordId: string, selectedId?: string, notice?: string) {
  const notion = notionFor(env);
  const member = await notion.findMember(discordId);
  if (!member) {
    return {
      content:
        "You're not linked to Notion yet. Ask a server admin to run `/link_member` and pick you.\n" +
        `Your Discord ID is \`${discordId}\`.`,
      embeds: [],
      components: [],
    };
  }
  if (!member.notionUserIds.length) {
    return {
      content: "Your row in the Discord ID database has no **Notion User**. Ask a server admin to fill it in.",
      embeds: [],
      components: [],
    };
  }
  const [tasks, schemas] = await Promise.all([notion.openTasks(member), notion.schemas()]);
  return {
    content: "",
    embeds: [tasksEmbed(member, tasks, new Date(), notion.timezone, notice)],
    components: taskComponents(tasks ?? [], schemas.tasks.statuses, selectedId),
  };
}

export async function handleInteraction(interaction: Interaction, env: Env, ctx: Context): Promise<Response> {
  // Commands are only registered in one server, but buttons could be copied elsewhere
  if (interaction.guild_id !== env.DISCORD_GUILD_ID) {
    return privateReply("This bot only works in its own server.");
  }
  const userId: string = interaction.member.user.id;
  const notion = notionFor(env);

  if (interaction.type === InteractionType.Component) {
    const id: string = interaction.data.custom_id;
    if (id === VIEW_BUTTON) {
      later(env, ctx, interaction, true, async () => editOriginal(env, interaction, await myTasks(env, userId)));
      return json({ type: ResponseType.DeferredMessage, data: { flags: EPHEMERAL } });
    }
    if (id === PICK_TASK) {
      const taskId: string = interaction.data.values[0];
      later(env, ctx, interaction, false, async () =>
        editOriginal(env, interaction, await myTasks(env, userId, taskId)),
      );
      return json({ type: ResponseType.DeferredUpdate });
    }
    if (id.startsWith(PICK_STATUS)) {
      const taskId = id.slice(PICK_STATUS.length);
      later(env, ctx, interaction, false, async () => {
        const member = await notion.findMember(userId);
        if (!member) throw new UserError("You're not linked to Notion anymore. Ask a server admin.");
        const status = await notion.setStatus(taskId, interaction.data.values[0], member);
        const task = (interaction.message?.components ?? [])
          .flatMap((row: any) => row.components)
          .find((c: any) => c.custom_id === PICK_TASK)
          ?.options?.find((o: any) => o.value === taskId);
        const name = task ? `**${linkText(task.label)}**` : "That task";
        await editOriginal(env, interaction, await myTasks(env, userId, undefined, `${name} is now ${status.name}.`));
      });
      return json({ type: ResponseType.DeferredUpdate });
    }
    if (id === REFRESH) {
      later(env, ctx, interaction, false, async () => editOriginal(env, interaction, await myTasks(env, userId)));
      return json({ type: ResponseType.DeferredUpdate });
    }
    return privateReply("That button is from an older version. Click **View My Tasks** again.");
  }

  if (interaction.type === InteractionType.Autocomplete) {
    const typed: string = interaction.data.options.find((o: any) => o.focused)?.value ?? "";
    let choices: { name: string; value: string }[] = [];
    if (interaction.data.name === "preview_brief") {
      choices = settings.briefs
        .filter((b) => b.name.toLowerCase().includes(typed.toLowerCase()))
        .slice(0, 25)
        .map((b) => ({ name: shorten(b.name, 80) + (b.channel ? "" : " (no channel yet)"), value: b.name }));
      return json({ type: ResponseType.Autocomplete, data: { choices } });
    }
    try {
      const entries = (await notion.roster()).filter((e) => e.name.toLowerCase().includes(typed.toLowerCase()));
      entries.sort((a, b) => Number(!!a.discordId) - Number(!!b.discordId) || a.name.localeCompare(b.name));
      choices = entries.slice(0, 25).map((e) => ({
        name: shorten(e.name, 80) + (e.discordId ? " (already linked)" : ""),
        value: e.pageId,
      }));
    } catch (error) {
      console.error("Autocomplete failed", error);
    }
    return json({ type: ResponseType.Autocomplete, data: { choices } });
  }

  if (interaction.type === InteractionType.Command) {
    const name: string = interaction.data.name;
    if (name === "deploy_dashboard") {
      later(env, ctx, interaction, true, async () => {
        try {
          await discord("POST", `/channels/${interaction.channel_id}/messages`, dashboardMessage(), env.DISCORD_TOKEN);
        } catch (error) {
          if (error instanceof DiscordError && error.status === 403) {
            throw new UserError(
              "I can't post here. Give me **View Channel**, **Send Messages** and **Embed Links** in this channel, then try again.",
            );
          }
          throw error;
        }
        await editOriginal(env, interaction, {
          content: "Dashboard posted. Pin it so people can find it, and delete any older one.",
        });
      });
      return json({ type: ResponseType.DeferredMessage, data: { flags: EPHEMERAL } });
    }
    if (name === "link_member") {
      const option = (key: string) => interaction.data.options.find((o: any) => o.name === key)?.value;
      const memberId: string = option("member");
      later(env, ctx, interaction, true, async () => {
        const entry = await notion.linkMember(option("person"), memberId);
        let content = `<@${memberId}> is now linked to **${escapeMarkdown(entry.name)}**.`;
        if (!entry.notionUserIds.length) {
          content += " Their **Notion User** is empty, so fill that in before they check their tasks.";
        }
        await editOriginal(env, interaction, { content });
      });
      return json({ type: ResponseType.DeferredMessage, data: { flags: EPHEMERAL } });
    }
    if (name === "preview_brief") {
      const option = (key: string) => interaction.data.options?.find((o: any) => o.name === key)?.value;
      const brief = findBrief(option("brief") ?? "");
      if (!brief) {
        const names = settings.briefs.map((b) => b.name).join(", ") || "none yet";
        return privateReply(`There's no brief called that in bot.config.ts. The briefs are: ${names}.`);
      }
      later(env, ctx, interaction, true, async () => {
        const now = new Date();
        const data = await loadBriefData(notion, [brief], now);
        if (option("post")) {
          await postBrief(env, brief, briefMessage(brief, data, now, notion.timezone));
          await editOriginal(env, interaction, { content: `Posted the **${escapeMarkdown(brief.name)}** brief in <#${brief.channel}>.` });
        } else {
          const preview = briefMessage(brief, data, now, notion.timezone, false);
          const where = brief.channel ? `<#${brief.channel}>` : "no channel yet: set one in bot.config.ts";
          await editOriginal(env, interaction, {
            ...preview,
            content: `Preview, only you can see this. It's posted in ${where}.`,
            allowed_mentions: NO_MENTIONS,
          });
        }
      });
      return json({ type: ResponseType.DeferredMessage, data: { flags: EPHEMERAL } });
    }
  }
  return privateReply("I don't know that command. Run `npm run setup` again to update the commands.");
}
