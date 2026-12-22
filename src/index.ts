/** The Cloudflare Worker: Discord sends every click and command here. */

import type { ExecutionContext, ScheduledController } from "@cloudflare/workers-types";
import { runBriefs } from "./brief.ts";
import { COMMANDS, commandsSignature } from "./commands.ts";
import { missingSettings } from "./config.ts";
import type { Env } from "./config.ts";
import { discord, InteractionType, ResponseType, verifyRequest } from "./discord.ts";
import { DEEP_PATH, handleDeepApi } from "./deep.ts";
import { handleInteraction, json, notionFor } from "./interactions.ts";
import { MAX_UPDATES, sync } from "./sync.ts";

let commandsChecked = false;

/** After an update adds or changes a command, register the new set in the server. */
export async function ensureCommands(env: Env): Promise<void> {
  if (commandsChecked) return;
  const path = `/applications/${env.DISCORD_APPLICATION_ID}/guilds/${env.DISCORD_GUILD_ID}/commands`;
  const registered = await discord("GET", path, undefined, env.DISCORD_TOKEN);
  if (commandsSignature(registered) !== commandsSignature(COMMANDS)) {
    await discord("PUT", path, COMMANDS, env.DISCORD_TOKEN);
    console.log("Updated the slash commands");
  }
  commandsChecked = true;
}

/** Every 15 minutes: weekly briefs that are due, then catching up on Notion changes. */
export async function onSchedule(env: Env, at: Date): Promise<void> {
  const notion = notionFor(env);
  let briefs = 0;
  try {
    briefs = await runBriefs(env, notion, at);
  } catch (error) {
    console.error("Briefs failed", error);
  }
  try {
    await ensureCommands(env);
  } catch (error) {
    console.error("Couldn't check the slash commands", error);
  }
  try {
    // Briefs use some of the run's 50 outgoing requests, so sync makes fewer changes then
    const counts = await sync(notion, briefs ? Math.max(5, MAX_UPDATES - 10 - briefs) : MAX_UPDATES);
    console.log("Sync done", counts);
  } catch (error) {
    console.error("Sync failed", error);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // The Deep View page itself is a static file in public/deep/, served before the Worker runs
    if (url.pathname.startsWith(`${DEEP_PATH}api/`)) {
      if (missingSettings(env).length) return Response.json({ error: "The bot isn't set up yet." }, { status: 503 });
      return handleDeepApi(request, env, url.pathname.slice(`${DEEP_PATH}api/`.length));
    }
    if (request.method !== "POST") {
      const missing = missingSettings(env);
      return new Response(
        missing.length ? `Not set up yet. Missing: ${missing.join(", ")}. Run npm run setup.` : "Task bot is running.",
      );
    }
    const body = await request.text();
    const valid = await verifyRequest(
      body,
      request.headers.get("X-Signature-Ed25519"),
      request.headers.get("X-Signature-Timestamp"),
      env.DISCORD_PUBLIC_KEY ?? "",
    );
    if (!valid) return new Response("Bad request signature", { status: 401 });

    const interaction = JSON.parse(body);
    if (interaction.type === InteractionType.Ping) return json({ type: ResponseType.Pong });
    return handleInteraction(interaction, env, ctx, url.origin);
  },

  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (missingSettings(env).length) return;
    ctx.waitUntil(onSchedule(env, new Date(event.scheduledTime)));
  },
};
