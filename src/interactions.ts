/** Handles every click and command Discord sends to the Worker. */

import settings from "../bot.config.ts";
import { briefMessage, findBrief, loadBriefData, postBrief } from "./brief.ts";
import { UserError } from "./config.ts";
import type { Env } from "./config.ts";
import {
  Action,
  bulkDoneModal,
  cardTasks,
  checkedTasks,
  dashboardMessage,
  escapeMarkdown,
  noticeCard,
  parseCardId,
  shorten,
  tasksCard,
  DEEP_BUTTON,
  VIEW_BUTTON,
} from "./dashboard.ts";
import { deepLink, LINK_MINUTES } from "./deep.ts";
import type { CardOptions } from "./dashboard.ts";
import { ADMIN_PERMISSION, discord, DiscordError, EPHEMERAL, InteractionType, ResponseType } from "./discord.ts";
import { howtoCard } from "./howto.ts";
import { linkAll } from "./linkall.ts";
import { MAIN, Notion, NotionError, sprintsOf } from "./notion.ts";
import { BULK_ADD_FORM, bulkAdd, bulkAddForm, formValues, isUndo, quickAdd, quickAddChoices, undoAdd } from "./quickadd.ts";
import type { RosterEntry } from "./notion.ts";
import { doneStatus } from "./statuses.ts";

type Interaction = any;
interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

const NO_MENTIONS = { parse: [] };
const LINK_ALL_CONTINUE = "taskbot:linkall";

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

/** The member's private task card, ready to send. */
export async function myTasks(env: Env, discordId: string, options: CardOptions = {}) {
  const notion = notionFor(env);
  const member = await notion.findMember(discordId);
  if (!member) {
    return noticeCard(
      "You're not linked to Notion yet. Ask a server admin to run `/linkmember` and pick you.\n" +
        `Your Discord ID is \`${discordId}\`.`,
    );
  }
  if (!member.notionUserIds.length) {
    return noticeCard("Your row in the Discord ID database has no **Notion User**. Ask a server admin to fill it in.");
  }
  const [sprints, schemas] = await Promise.all([notion.currentSprints(), notion.schemas()]);
  const tasks = sprints.length ? await notion.unfinishedTasks(sprints, member.notionUserIds) : null;
  const statuses = new Map(schemas.boards.map((b) => [b.key, b.tasks.statuses]));
  return tasksCard(
    member,
    sprintsOf(sprints, tasks ?? []),
    tasks,
    (task) => statuses.get(task.board) ?? [],
    new Date(),
    notion.timezone,
    options,
  );
}

async function linkedMember(notion: Notion, discordId: string): Promise<RosterEntry> {
  const member = await notion.findMember(discordId);
  if (!member) throw new UserError("You're not linked to Notion anymore. Ask a server admin.");
  return member;
}

/** The main database's finished status. setStatus finds the matching one for a task in another database. */
async function doneId(notion: Notion): Promise<string> {
  const { boards } = await notion.schemas();
  const done = doneStatus(boards.find((b) => b.key === MAIN)!.tasks.statuses);
  if (!done) throw new UserError("The Tasks database has no finished status, like Done.");
  return done.id;
}

const isAdmin = (interaction: Interaction) =>
  (BigInt(interaction.member?.permissions ?? "0") & BigInt(ADMIN_PERMISSION)) !== 0n;

function linkAllReply(result: { content: string; more: boolean }) {
  return {
    content: result.content,
    components: result.more
      ? [{ type: 1, components: [{ type: 2, style: 1, custom_id: LINK_ALL_CONTINUE, label: "Continue" }] }]
      : [],
  };
}

/** Open Deep View: as an Activity, or with a private link to it. */
async function openDeepView(env: Env, origin: string, userId: string): Promise<Response> {
  if (settings.deepView === "activity") return json({ type: ResponseType.LaunchActivity });
  return json({
    type: ResponseType.Message,
    data: {
      flags: EPHEMERAL,
      content:
        `Here's your Deep View: your whole sprint as a table, with filters and checkboxes. ` +
        `The link is only for you and works for ${LINK_MINUTES} minutes, so don't share it.`,
      components: [
        {
          type: 1,
          components: [{ type: 2, style: 5, label: "Open Deep View", url: await deepLink(env, origin, userId) }],
        },
      ],
      allowed_mentions: NO_MENTIONS,
    },
  });
}

export async function handleInteraction(
  interaction: Interaction,
  env: Env,
  ctx: Context,
  origin = "",
): Promise<Response> {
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
    if (id === DEEP_BUTTON) {
      return openDeepView(env, origin, userId);
    }
    if (id === LINK_ALL_CONTINUE) {
      if (!isAdmin(interaction)) return privateReply("Only server admins can do that.");
      later(env, ctx, interaction, false, async () => editOriginal(env, interaction, linkAllReply(await linkAll(env, notion))));
      return json({ type: ResponseType.DeferredUpdate });
    }
    if (isUndo(id)) {
      later(env, ctx, interaction, false, async () => editOriginal(env, interaction, await undoAdd(notion, id, interaction.message)));
      return json({ type: ResponseType.DeferredUpdate });
    }
    const card = parseCardId(id);
    if (card?.action === Action.Bulk) {
      // A pop-up has to be the immediate answer, so it lists the tasks already on the card
      const tasks = cardTasks(interaction.message);
      if (!tasks.length) return privateReply("There are no tasks on this card to mark done.");
      return json({ type: ResponseType.Modal, data: bulkDoneModal(tasks, card.page) });
    }
    if (card) {
      const { action, page, taskId } = card;
      const value: string | undefined = interaction.data.values?.[0];
      later(env, ctx, interaction, false, async () => {
        let options: CardOptions = { page };
        if (action === Action.Pick) {
          options = { page, selectedId: value };
        } else if ((action === Action.Done || action === Action.Status) && taskId) {
          const member = await linkedMember(notion, userId);
          const status = await notion.setStatus(taskId, action === Action.Done ? await doneId(notion) : value!, member);
          const name = cardTasks(interaction.message).find((t) => t.id === taskId)?.name;
          const which = name ? `**${escapeMarkdown(shorten(name, 80))}**` : "That task";
          options = { page, notice: status.isDone ? `✅ ${which} is done.` : `${which} is now ${status.name}.` };
        }
        await editOriginal(env, interaction, await myTasks(env, userId, options));
      });
      return json({ type: ResponseType.DeferredUpdate });
    }
    return privateReply("That button is from an older version. Click **Legacy View** again.");
  }

  if (interaction.type === InteractionType.ModalSubmit) {
    if (interaction.data.custom_id === BULK_ADD_FORM) {
      const form = formValues(interaction.data);
      later(env, ctx, interaction, true, async () => editOriginal(env, interaction, await bulkAdd(notion, env, userId, form)));
      return json({ type: ResponseType.DeferredMessage, data: { flags: EPHEMERAL } });
    }
    const card = parseCardId(interaction.data.custom_id);
    if (card?.action !== Action.BulkSubmit) return privateReply("That form is from an older version. Try again.");
    const taskIds = checkedTasks(interaction.data);
    later(env, ctx, interaction, false, async () => {
      const member = await linkedMember(notion, userId);
      const done = await doneId(notion);
      let marked = 0;
      const problems: string[] = [];
      for (const taskId of taskIds) {
        try {
          await notion.setStatus(taskId, done, member);
          marked++;
        } catch (error) {
          if (!(error instanceof UserError)) throw error;
          problems.push(error.message);
        }
      }
      let notice = `✅ Marked ${marked} ${marked === 1 ? "task" : "tasks"} done.`;
      if (problems.length) notice += ` ${problems.length} couldn't be changed: ${problems[0]}`;
      await editOriginal(env, interaction, await myTasks(env, userId, { page: card.page, notice }));
    });
    return json({ type: ResponseType.DeferredUpdate });
  }

  if (interaction.type === InteractionType.Autocomplete) {
    const focused = interaction.data.options.find((o: any) => o.focused);
    const typed: string = focused?.value ?? "";
    let choices: { name: string; value: string }[] = [];
    if (interaction.data.name === "previewbrief") {
      choices = settings.briefs
        .filter((b) => b.name.toLowerCase().includes(typed.toLowerCase()))
        .slice(0, 25)
        .map((b) => ({ name: shorten(b.name, 80) + (b.channel ? "" : " (no channel yet)"), value: b.name }));
      return json({ type: ResponseType.Autocomplete, data: { choices } });
    }
    if (interaction.data.name === "quickadd") {
      try {
        choices = await quickAddChoices(notion, env, interaction.member, focused?.name ?? "", typed);
      } catch (error) {
        console.error("Autocomplete failed", error);
      }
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
    if (name === "howto") {
      const card = howtoCard(origin, isAdmin(interaction));
      return json({ type: ResponseType.Message, data: { ...card, flags: card.flags | EPHEMERAL, allowed_mentions: NO_MENTIONS } });
    }
    if (name === "deepview") return openDeepView(env, origin, userId);
    if (name === "bulkadd") return json({ type: ResponseType.Modal, data: bulkAddForm() });
    if (name === "quickadd") {
      const given = Object.fromEntries((interaction.data.options ?? []).map((o: any) => [o.name, String(o.value)]));
      later(env, ctx, interaction, true, async () => editOriginal(env, interaction, await quickAdd(notion, env, userId, given)));
      return json({ type: ResponseType.DeferredMessage, data: { flags: EPHEMERAL } });
    }
    if (name === "deploydashboard") {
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
    if (name === "linkmember") {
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
    if (name === "linkall") {
      later(env, ctx, interaction, true, async () => editOriginal(env, interaction, linkAllReply(await linkAll(env, notion))));
      return json({ type: ResponseType.DeferredMessage, data: { flags: EPHEMERAL } });
    }
    if (name === "previewbrief") {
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
