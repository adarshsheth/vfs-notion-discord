# Handing the bot over

Do this **before** the current owner leaves, and before they delete their Discord account. It takes about 10 minutes.

## What depends on a person

None of the tokens belong to a person. The Discord token belongs to the app, the Notion token to the workspace, and the running Worker to the Cloudflare account. So the bot keeps running if the person who set it up deletes their accounts. What a person can take with them is the ability to **manage** things, such as resetting a token or redeploying. The fix is for a shared team account (the team email) to own everything, with current members added as admins.

| Thing | Owner | Managed by | If a person disappears |
|---|---|---|---|
| Discord bot | A developer **Team** owned by the team's Discord account | Members' own accounts as **Admin** | Nothing to do, as long as the team account still owns the Team. See [the rescue steps](#if-the-discord-owner-is-already-gone) if a person owned it |
| Cloudflare account | The team email | Members as **Super Administrators** | Nothing to do |
| Notion connection | The Notion workspace | Any Workspace Owner | Keeps working |
| This GitHub repo, including `bot.config.ts` | A GitHub organization | Members | The running bot is fine, but you can't change settings or update it |
| Auto-deploy token (`CLOUDFLARE_API_TOKEN` in the repo's Actions secrets) | The team Cloudflare account | Whoever manages the repo | Pushes stop deploying. Make a new token, see the [README](README.md#updating-the-bot) |
| `.env` and the team account's logins | The team's password manager | Whoever has access | Make new tokens and run setup again |

Store the team account's password, two-factor codes and recovery codes in the password manager, not on one person's phone. Give it a recovery email or phone that the team controls.

## Handover checklist

**The person leaving**

- [ ] Discord: on the [Teams page](https://discord.com/developers/teams), invite the new person as **Admin** (they need two-factor authentication). If you, rather than the team account, own the Team, [transfer ownership](https://support-dev.discord.com/hc/en-us/articles/34905402845591-How-to-Transfer-Ownership-of-a-Developer-Team) to the team's Discord account now. Only the current owner can do this.
- [ ] Cloudflare: under **Manage Account > Members**, [add the new person as a Super Administrator](https://developers.cloudflare.com/fundamentals/account/change-super-admin).
- [ ] Notion: make the new person a Workspace Owner.
- [ ] Give them access to the GitHub repo (as an admin, so they can manage its secrets) and to the password manager entries: `.env` and the team account.

**The new owner**

- [ ] Make sure the Discord Team still has a second Admin, and Cloudflare a second Super Administrator.
- [ ] Reset both tokens, because the person leaving has seen them:
  - Discord: your app > **Bot** > **Reset Token**
  - Notion: your connection > **Configuration** > refresh the API token
- [ ] Put the `.env` file in the repo folder, run `npm install` and `npm run setup`, and paste the new tokens. Press Enter to keep everything else. When setup asks about Cloudflare, make sure it names the team account.
- [ ] Click **View My Tasks** in Discord, and run `/preview_brief`, to confirm it works.
- [ ] Run `/link_all` for anyone new, and check **Link Notes** in the Discord ID database for rows it couldn't link.
- [ ] Save the new `.env` in the password manager.
- [ ] Remove the person who left from the Discord Team, Cloudflare and the Notion workspace.
- [ ] If the person leaving knew the team account's password, change it and save the new one.
- [ ] If the person leaving made the auto-deploy token under their own Cloudflare login, make a new one as the team account and replace `CLOUDFLARE_API_TOKEN` in the repo's Actions secrets.

## If the Discord owner is already gone

If someone else is an Admin or Developer on the Team, they can still reset the token and keep the bot running. Ownership itself is stuck, so plan to replace the bot when convenient.

If nobody can get in, replace it. **No data is lost**, because tasks and member links all live in Notion:

1. Create a new Discord bot (step 2 in the [README](README.md#2-create-the-discord-bot)).
2. Run `npm run setup` with the new Discord token. Press Enter to keep the Notion one.
3. In Discord, run `/deploy_dashboard`, delete the old dashboard message and kick the old bot.

## If nobody can get into Cloudflare

Make a new team Cloudflare account and run `npm run setup` again. Setup deploys a new Worker there and points Discord at it. Then update `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the repo's Actions secrets.
