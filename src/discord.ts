/** Small helpers for Discord's HTTP API. */

export const API = "https://discord.com/api/v10";
const USER_AGENT = "DiscordBot (notion-task-bot, 1.0)";

export const InteractionType = { Ping: 1, Command: 2, Component: 3, Autocomplete: 4, ModalSubmit: 5 } as const;
export const ResponseType = {
  Pong: 1,
  Message: 4,
  DeferredMessage: 5,
  DeferredUpdate: 6,
  Autocomplete: 8,
  Modal: 9,
  LaunchActivity: 12,
} as const;
export const EPHEMERAL = 1 << 6;
/** Discord's newer message layout: boxes, sections and buttons beside text. No embeds. */
export const IS_COMPONENTS_V2 = 1 << 15;
/** Manage Server */
export const ADMIN_PERMISSION = String(1 << 5);
/** View Channels + Send Messages + Embed Links */
export const BOT_PERMISSIONS = String((1 << 10) | (1 << 11) | (1 << 14));

export class DiscordError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(`Discord ${status}: ${message}`);
    this.status = status;
  }
}

export function inviteUrl(applicationId: string): string {
  return (
    `https://discord.com/oauth2/authorize?client_id=${applicationId}` +
    `&scope=bot+applications.commands&permissions=${BOT_PERMISSIONS}`
  );
}

/** Call Discord. Pass a bot token for bot endpoints; webhook endpoints need none. */
export async function discord(method: string, path: string, body?: unknown, botToken?: string): Promise<any> {
  const headers: Record<string, string> = { "User-Agent": USER_AGENT };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (botToken) headers.Authorization = `Bot ${botToken}`;
  const response = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new DiscordError(response.status, await response.text());
  return response.status === 204 ? null : response.json();
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (!/^([0-9a-f]{2})+$/i.test(hex)) throw new Error("not hex");
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

let cachedKey: { hex: string; key: CryptoKey } | undefined;

/** Check that a request really came from Discord. */
export async function verifyRequest(
  body: string,
  signature: string | null,
  timestamp: string | null,
  publicKey: string,
): Promise<boolean> {
  if (!signature || !timestamp) return false;
  try {
    if (cachedKey?.hex !== publicKey) {
      const key = await crypto.subtle.importKey("raw", hexToBytes(publicKey), { name: "Ed25519" }, false, ["verify"]);
      cachedKey = { hex: publicKey, key };
    }
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      cachedKey.key,
      hexToBytes(signature),
      new TextEncoder().encode(timestamp + body),
    );
  } catch {
    return false;
  }
}
