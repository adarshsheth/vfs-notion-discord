# Notion tasks in Discord

- **My tasks:** click **View My Tasks** in Discord to get a private card of your open Notion tasks for the current sprint. Each task has a **Done** button, **Mark several done** opens a pop-up with a checkbox per task, and a menu changes a task to any other status.
- **Weekly briefs:** each sub-team gets a summary of its tasks, posted to its own channel on its own schedule.
- **Housekeeping:** every 15 minutes the bot fills in Notion's **Completed On** and **Team Member** columns, so the Deadline Health and On-Time Rate formulas work.

Notion stays the source of truth. The bot runs free on Cloudflare Workers, so nobody has to keep a computer on. Nothing is stored outside Notion and your Cloudflare secrets.

**Taking over from someone, or leaving the team?** Read [HANDOVER.md](HANDOVER.md).

## Where everything is set

| What | Where | How to change it |
|---|---|---|
| Tokens, which Discord server, which Notion databases | Cloudflare secrets, plus `.env` on whoever ran setup | `npm run setup`. Press Enter to keep anything that hasn't changed |
| Timezone, Notion column names, weekly briefs (sub-team, channel, day, time, contents) | [`bot.config.ts`](bot.config.ts), in this repo | Edit it, then push to GitHub. See [Updating the bot](#updating-the-bot) |
| Which channel has the **View My Tasks** button | Wherever you ran `/deploy_dashboard` | Run `/deploy_dashboard` in the new channel and delete the old message |
| Who is who | The Discord ID database in Notion | Add a row, then `/link_all` or `/link_member` |
| Programs, sprints, views, formulas | Notion | Edit them in Notion. If you add a program, add a brief for it in `bot.config.ts` too |
| Who can use the admin commands | Discord: **Server Settings > Integrations >** the bot | Commands need **Manage Server** by default. You can allow other roles or channels there |

## Setup (about 20 minutes, once)

You need:

- [Node.js](https://nodejs.org) 22.18 or newer, on any computer. It's only used to run setup.
- A **shared team email account**, such as a team Gmail. It owns everything below, so nothing depends on one person staying. Keep its password, two-factor codes and recovery codes in the team's password manager.
- A free [Cloudflare](https://dash.cloudflare.com/sign-up) account made with the team email. Add at least one person as a second Super Administrator. Don't use your personal account.
- **Manage Server** permission in Discord, and two-factor authentication on your Discord account.
- To be a **Workspace Owner** in Notion.

**The team account owns, people manage.** Make the team account the owner of the Discord developer Team and the Cloudflare account. Then add current members' own accounts as Admins or Super Administrators, and do day-to-day work from those. Each change then shows who made it, and nobody has to transfer ownership when they leave.

### 1. Check your Notion databases

Each column needs the right type. If yours has a different name, put that name in the `notion` section of [`bot.config.ts`](bot.config.ts). Capitalisation doesn't matter.

| Database | Column | Type | Needed? |
|---|---|---|---|
| **Tasks** | Status | Status | Yes |
| | Assignee | Person | Yes |
| | Sprint | Relation to Sprints. Notion adds it when you **Turn on sprints** | Yes |
| | Program | Select. Each option is a sub-team | For briefs per sub-team |
| | Deadline | Date | Optional, shows due dates and late tasks |
| | Completed On | Date | Optional, the bot fills it in |
| | Team Member | Relation to the Discord ID database | Optional, the bot fills it in, for On-Time Rate |
| **Discord ID** | Name | Title | Yes, the person's name |
| | Notion User | Person | Yes |
| | Discord ID | **Text** (not Number, which corrupts long IDs) | Yes, `/link_all` or `/link_member` fills it in |
| | Discord Name | Text | Optional, `/link_all` writes each person's Discord name here |
| | Link Notes | Text | Optional, `/link_all` explains here how each row was matched, or why it wasn't |
| **Sprints** | A status with a `Current` option, or a `Dates` date range | Status or Date | Yes |

Every status in Notion's **Complete** group counts as finished.

The VFS databases are already set up this way. They also have a **Deadline Health** formula on Tasks and an **On-Time Rate** formula on the Discord ID database. Both use Completed On and Team Member.

### 2. Create the Discord bot

1. Make a Discord account with the team email and turn on two-factor authentication for it. Signed in as that account, create a Team on the [Teams page](https://discord.com/developers/teams). Then invite current members' own accounts as **Admin**. A Team has exactly one owner, and only the owner can hand it over, so the owner should be the account that never leaves.
2. On the [Applications page](https://discord.com/developers/applications), click **New Application** and choose that Team, **not Personal**. If you already made the app under your own account, use **General Information > Transfer App to Team**.
3. Open **Bot** and turn off **Public Bot**, so only Team members can add it to servers. Turn on **Server Members Intent**, which `/link_all` needs to read the member list, and click **Save Changes**. Then click **Reset Token** and copy the token.

### 3. Create the Notion connection

A Notion connection belongs to the workspace, not to the person who made it, so it keeps working after they leave. Adding the team email to Notion is optional. It's worth doing only if the workspace has no other long-lived Workspace Owner, and on a paid plan it uses a seat.

1. In the [Notion Developer portal](https://app.notion.com/developers/connections), click **New connection** and choose **API token**. Don't use a personal access token, because those stop working when their owner leaves.
2. Under **Configuration**, allow it to read and update content, and to read user information without email addresses, so briefs can show the names of people who aren't linked yet. Then copy the API token.
3. Under **Content access**, add the Tasks, Discord ID and Sprints databases.

### 4. Run setup

```sh
git clone <this repo's URL>
cd vfs-notion-discord
npm install
npm run setup
```

Paste the two tokens when asked. Setup then:

1. gives you the link to invite the bot, and finds your server and databases,
2. checks Notion and `bot.config.ts`,
3. shows which Cloudflare account you're logged in to and asks before deploying. Answer **n** if it isn't the team account, and it logs you out and opens the Cloudflare login,
4. deploys the Worker, saves the tokens as Cloudflare secrets, registers the commands, and connects Discord to the Worker.

The first time an account deploys, Cloudflare may say it needs a `workers.dev` subdomain. Setup gives you a link to the Workers & Pages page. Opening it sets one up.

Setup also writes everything to `.env` on your computer. Save that file in the team's password manager, then you can delete it.

### 5. Turn it on in Discord

1. Add a row to the Discord ID database for each person, with their name and their **Notion User**. Leave **Discord ID** empty.
2. Run `/link_all`. It links every row whose name matches exactly one person's name in the server, and writes what it found in **Discord Name** and **Link Notes**:
   - It tries each member's server nickname, display name and username. Capitals, accents, punctuation and tags like `(Uplift)` or `| Uplift` are ignored.
   - It never changes a row that's already linked, and never links a row when the match isn't certain. Two members with the same name, two rows with the same name, or no match at all are written in **Link Notes** instead.
   - It updates up to 35 rows at a time. If there are more, click **Continue**. Running it again is safe, and only changes what's different.
3. Sort out the rest with `/link_member`: pick the person, then their row. Unlinked people are listed first. You can also ask people to set their server nickname to their name in Notion, then run `/link_all` again. If someone who isn't linked clicks the button, the bot tells them to ask an admin.
4. Run `/deploy_dashboard` in the channel where you want the button, then pin the message. Everyone sees the button, but each person's task list is private to them.

You don't tell the bot about channels: it posts the dashboard wherever you run `/deploy_dashboard`. If that channel or its category is private, give the bot's role **View Channel**, **Send Messages** and **Embed Links** there. Do the same in each brief's channel.

### 6. Set up the weekly briefs

1. In Discord, turn on **User Settings > Advanced > Developer Mode**. Then right-click each sub-team's channel and choose **Copy Channel ID**.
2. In [`bot.config.ts`](bot.config.ts), paste each ID into its brief's `channel`, and set `days` and `time`. A brief with no channel is off. The comments in the file explain every option, including which parts to show and whether to notify people with late tasks.
3. Run `npm run check`. It confirms each channel is in your server and each program exists in Notion.
4. Push the change to GitHub, or run `npm run deploy`. See [Updating the bot](#updating-the-bot).
5. In Discord, run `/preview_brief` to see a brief privately. Add `post: True` to post it to its channel now.

Each brief shows:

- open tasks that are late,
- tasks due in the next 7 days,
- how many open tasks each person has,
- what was finished in the last 7 days.

Linked people show as Discord names, but nobody gets a notification unless you set `pingPeople: true`.

## Updating the bot

Changing `bot.config.ts` or the code means uploading the new version to Cloudflare. Your tokens stay saved in Cloudflare either way.

**Automatically, from GitHub (recommended).** Every push to `main` runs the tests and deploys, so you can edit `bot.config.ts` on github.com and the bot updates itself in about two minutes. To turn it on once:

1. In Cloudflare, signed in as the team account, go to **Manage Account > Account API Tokens > Create Token** and use the **Edit Cloudflare Workers** template. If you only see **My Profile > API Tokens**, make it there while signed in as the team account. Either way, it doesn't depend on any one person.
2. In the GitHub repo, go to **Settings > Secrets and variables > Actions** and add two secrets:
   - `CLOUDFLARE_API_TOKEN`: the token from step 1.
   - `CLOUDFLARE_ACCOUNT_ID`: shown on the Workers & Pages page.
3. Check the **Actions** tab after your next push. A red ❌ means the tests or `bot.config.ts` had a problem, and nothing was deployed. Click it to see why.

**By hand.** `git pull`, then `npm run deploy`. This runs the tests first. It needs `npm install`, and `wrangler login` as the team Cloudflare account.

Either way, if an update adds or changes a slash command, the bot registers it in your server within 15 minutes. You don't need to run setup again.

## Everyday jobs

| Job | How |
|---|---|
| Someone joins | Add a row to the Discord ID database with their name and Notion User, then `/link_all` or `/link_member` |
| Someone leaves | Delete their row in the Discord ID database |
| Add or change a weekly brief | Edit `briefs` in `bot.config.ts`, then push |
| Rename a Notion column | Rename it in the `notion` section of `bot.config.ts` too, then push |
| Add a program | Add the option to **Program** in Notion, and a brief for it in `bot.config.ts` |
| Move the dashboard | `/deploy_dashboard` in the new channel, then delete the old message |
| Check for problems | `npm run check` (needs `.env`) |
| Watch errors live | `npm run logs`, or the Worker's **Logs** tab in Cloudflare |
| Change a token, the server or a database | `npm run setup` |

## How it works

- Discord sends each click and command to the Worker, which answers "thinking…" straight away and finishes the Notion work in the background.
- Every 15 minutes the Worker:
  - posts any brief whose time falls in the last 15 minutes,
  - fills in **Completed On** for tasks finished in Notion itself, and clears it for reopened tasks,
  - fills in **Team Member** from **Assignee**.

  It makes at most 35 changes per run because of Cloudflare's free-plan limit, so a big backlog catches up over a few runs. It doesn't update **Team Member** when a task is reassigned. Change that by hand.
- The task card shows 8 tasks per page, because Discord allows 40 buttons, menus and text blocks per message. Use ◀ ▶ for more. **Mark several done** lists the tasks on the current page, up to Discord's limit of 10 checkboxes.
- Briefs and task lists only include tasks in the sprint marked **Current**. A brief's "finished" list includes any task with a recent **Completed On** date.
- The free plan allows 100,000 requests a day, shared with any other Workers on the account. This bot uses a few per click, and about 100 a day on its own.
- Commands only exist in your server, and the Worker ignores clicks from anywhere else.

## Development

```sh
npm test            # no credentials needed
npm run typecheck
npm run dev         # local Worker; put test settings in .dev.vars
```

| File | What it does |
|---|---|
| `bot.config.ts` | Settings |
| `src/notion.ts` | Talks to Notion |
| `src/interactions.ts` | Handles clicks and commands |
| `src/dashboard.ts` | Builds the dashboard and task list messages |
| `src/brief.ts` | Weekly briefs |
| `src/sync.ts` | The 15-minute housekeeping |
| `src/index.ts` | The schedule |
| `scripts/setup.ts` | Setup and check |
