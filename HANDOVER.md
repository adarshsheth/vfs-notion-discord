# Handing the bot over

Do this **before** the current owner leaves, and before they delete their Discord account. It takes about 10 minutes.

## What depends on a person

None of the tokens belong to a person. The Discord token belongs to the app, the Notion token to the workspace, and the running Worker to the Cloudflare account. So the bot keeps running if the person who set it up deletes their accounts. What a person can take with them is the ability to **manage** things, such as resetting a token or redeploying. The fix is for a shared team account (the team email) to own everything, with current members added as admins.

| Thing | Owner | Managed by | If a person disappears |
|---|---|---|---|
| Discord bot | A developer **Team**. For now it's owned by Adarsh Sheth's personal Discord account, because app verification needs the owner's ID. See [Deep View as a Discord Activity](#deep-view-as-a-discord-activity) | Members' own accounts as **Admin** | Hand over the Team **before** the owner leaves. It needs a Discord support ticket once the app is verified. See [the rescue steps](#if-the-discord-owner-is-already-gone) if they're already gone |
| Cloudflare account | The team email | Members as **Super Administrators** | Nothing to do |
| Notion connection | The Notion workspace | Any Workspace Owner | Keeps working |
| This GitHub repo, including `bot.config.ts` | A GitHub organization | Members | The running bot is fine, but you can't change settings or update it |
| Auto-deploy token (`CLOUDFLARE_API_TOKEN` in the repo's Actions secrets) | The team Cloudflare account | Whoever manages the repo | Pushes stop deploying. Make a new token, see the [README](README.md#updating-the-bot) |
| `.env` and the team account's logins | The team's password manager | Whoever has access | Make new tokens and run setup again |

Store the team account's password, two-factor codes and recovery codes in the password manager, not on one person's phone. Give it a recovery email or phone that the team controls.

## Handover checklist

**The person leaving**

- [ ] Discord: on the [Teams page](https://discord.com/developers/teams), invite the new person as **Admin** (they need two-factor authentication).
- [ ] Discord: if you own the developer Team, hand it over before you go. Only the current owner can. If the app is verified, that means a support ticket, which can take days, so start early. See [Handing over a verified Team](#handing-over-a-verified-team).
- [ ] Cloudflare: under **Manage Account > Members**, [add the new person as a Super Administrator](https://developers.cloudflare.com/fundamentals/account/change-super-admin).
- [ ] Notion: make the new person a Workspace Owner.
- [ ] Give them access to the GitHub repo (as an admin, so they can manage its secrets) and to the password manager entries: `.env` and the team account.

**The new owner**

- [ ] Make sure the Discord Team still has a second Admin, and Cloudflare a second Super Administrator.
- [ ] Reset both tokens, because the person leaving has seen them:
  - Discord: your app > **Bot** > **Reset Token**
  - Notion: your connection > **Configuration** > refresh the API token
  - If Deep View runs as an Activity: your app > **OAuth2** > **Reset Secret**, and paste it into setup
- [ ] Put the `.env` file in the repo folder, run `npm install` and `npm run setup`, and paste the new tokens. Press Enter to keep everything else. When setup asks about Cloudflare, make sure it names the team account.
- [ ] Click **Legacy View** and **Deep View** on the dashboard, and run `/preview_brief`, to confirm it all works.
- [ ] Run `/link_all` for anyone new, and check **Link Notes** in the Discord ID database for rows it couldn't link.
- [ ] Save the new `.env` in the password manager.
- [ ] Remove the person who left from the Discord Team, Cloudflare and the Notion workspace.
- [ ] If the person leaving knew the team account's password, change it and save the new one.
- [ ] If the person leaving made the auto-deploy token under their own Cloudflare login, make a new one as the team account and replace `CLOUDFLARE_API_TOKEN` in the repo's Actions secrets.

## Deep View as a Discord Activity

Deep View works now as a private link (`deepView: "link"` in `bot.config.ts`). The plan is to switch it to a Discord Activity once Discord verifies the app. The setup steps are in the [README](README.md#activity-inside-discord-after-discord-verifies-the-app).

**Why it needs verification.** Until Discord verifies the app, its Activity can only be opened by the developer Team and up to 50 App Testers (Developer Portal > your app > **App Testers**), and only in servers with fewer than 25 members. The VFS server is bigger than that.

**What verification needs.** Submit it under Developer Portal > your app > **App Verification**, which lists every requirement and shows which are met. When we checked, they included:

- the **owner of the developer Team** verifying their identity through Stripe, with a government ID. They must be 18 or older, and Discord may ask them to verify again later,
- two-factor authentication and a verified email for the Team,
- a **Terms of Service URL** and a **Privacy Policy URL**. The bot serves `/terms.html` and `/privacy.html`. Their text is in `web/legal/`,
- nothing harmful in the app's name, description or commands.

The review is expected to take a couple of days. Once it's verified, set `deepView: "activity"` and push.

**Status:** the Team was moved from the team account to Adarsh Sheth's personal account so he could verify his identity. Discord verified the app on December 22, 2026, and Deep View now runs as an Activity (`deepView: "activity"`). Members need Discord's **Use Activities** permission in the channel to open it. Update this line when the owner changes.

### Handing over a verified Team

Verification belongs to the Team owner's identity, so handing the Team over is harder once the app is verified:

- **Only the current owner can start it.** Admins can't do it for them, so do it before the owner leaves.
- **Use a support ticket.** Discord's [Teams ownership article](https://support-dev.discord.com/hc/en-us/articles/34905402845591-How-to-Transfer-Ownership-of-a-Developer-Team) says transferring a Team with verified apps either needs a ticket to Discord Developer Support or removes the apps' verification. Submit one at [support-dev.discord.com](https://support-dev.discord.com/hc/en-us/requests/new) and pick the developer product ownership transfer category. Include the **App ID** (General Information) and the **Team ID** (Teams page).
- **The new owner verifies their identity too.** Otherwise the app can lose its verification. If it loses it, Deep View as an Activity stops working in the VFS server: switch `deepView` back to `"link"` until it's verified again.
- **About the shared team account:** the plan is to hand the Team to the team's Discord account. Identity verification is of a real person, though, so whoever owns the account would verify it with their own ID. Check what Discord support says when you file the ticket.

Discord has also started a [self-serve transfer](https://support-dev.discord.com/hc/en-us/articles/43187479884951-Self-Serve-Verified-Ownership-Transfers) for verified apps owned by one person. That's for moving an app into a Team, not for changing a Team's owner, so it probably won't apply here.

## If the Discord owner is already gone

If someone else is an Admin or Developer on the Team, they can still reset the token and keep the bot running. Ownership itself is stuck, so plan to replace the bot when convenient.

If nobody can get in, replace it. **No data is lost**, because tasks and member links all live in Notion:

1. Create a new Discord bot (step 2 in the [README](README.md#2-create-the-discord-bot)).
2. Run `npm run setup` with the new Discord token. Press Enter to keep the Notion one.
3. In Discord, run `/deploy_dashboard`, delete the old dashboard message and kick the old bot.

## If nobody can get into Cloudflare

Make a new team Cloudflare account and run `npm run setup` again. Setup deploys a new Worker there and points Discord at it. Then update `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the repo's Actions secrets.
