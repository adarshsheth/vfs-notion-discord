# Notion tasks in Discord

- **My tasks**, private to each person, two ways from the dashboard in Discord:
  - **Legacy View:** a card in Discord with your open tasks for the current sprint. Each task has a **Done** button, **Mark several done** opens a pop-up with a checkbox per task, and a menu changes a task to any other status.
  - **Deep View:** the full board as a web page, with a table, search, filters, sorting and checkboxes. It opens from a private link with no sign-in, or inside Discord as an Activity once Discord has verified the app. See [Deep View](#deep-view).
- **Program view**, for leads: a **Program** tab in Deep View with everyone's tasks in their programs, as a list or a board. See [Program view](#program-view).
- **Assigning tasks**, for leads: an **Assign** tab in Deep View, and the commands `/quickadd` and `/bulkadd`. See [Assigning tasks](#assigning-tasks).
- **Weekly briefs:** each sub-team gets a summary of its tasks, posted to its own channel on its own schedule.
- **Housekeeping:** every 15 minutes the bot fills in Notion's **Completed On** and **Team Member** columns, so the Deadline Health and On-Time Rate formulas work.

Notion stays the source of truth. The bot runs free on Cloudflare Workers, so nobody has to keep a computer on. Nothing is stored outside Notion and your Cloudflare secrets.

**Just want to use the bot?** Run `/howto` in Discord, or read [docs/howto.md](docs/howto.md).

**Taking over from someone, or leaving the team?** Read [HANDOVER.md](HANDOVER.md).

## Where everything is set

| What | Where | How to change it |
|---|---|---|
| Tokens, which Discord server, which Notion databases | Cloudflare secrets, plus `.env` on whoever ran setup | `npm run setup`. Press Enter to keep anything that hasn't changed |
| Timezone, Notion column names, weekly briefs (sub-team, channel, day, time, contents) | [`bot.config.ts`](bot.config.ts), in this repo | Edit it, then push to GitHub. See [Updating the bot](#updating-the-bot) |
| Which channel has the dashboard buttons | Wherever you ran `/deploydashboard` | Run `/deploydashboard` in the new channel and delete the old message |
| Whether Deep View opens as a link or a Discord Activity | `deepView` in [`bot.config.ts`](bot.config.ts) | See [Deep View](#deep-view) |
| Who can assign tasks | `leads` in [`bot.config.ts`](bot.config.ts), or **Lead** in the Discord ID database | See [Assigning tasks](#assigning-tasks) |
| Who is who | The Discord ID database in Notion | Add a row, then `/linkall` or `/linkmember` |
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
| | RE | Person. The one person responsible, or responsible engineer. A column called RO or Assignee works too. In Notion, set the column's **Limit** to 1 person | Yes |
| | Contributors | Person | Optional, people helping. They see the task but can't finish it |
| | Sprint | Relation to Sprints. Notion adds it when you **Turn on sprints** | Yes |
| | Program | Select. Each option is a sub-team | For briefs per sub-team |
| | Supporting | Multi-select, spelled like the programs | Optional, those programs' leads see the task too |
| | Team | Select | Optional, a team inside a program, like SUAS in VFD |
| | Subteam | Multi-select or Select | Optional, who does the work, like Structures. Each database has its own list |
| | Subtasks Done, Part Of | Formulas that give text, like `1 of 2` | Optional, for tasks split into Notion sub-items |
| | Deadline | Date | Optional, shows due dates and late tasks |
| | Completed On | Date | Optional, the bot fills it in |
| | Team Member | Relation to the Discord ID database | Optional, the bot fills it in, for On-Time Rate |
| | Assigned By | Text | Optional, the bot writes which lead created a task |
| **Discord ID** | Name | Title | Yes, the person's name |
| | Notion User | Person | Yes |
| | Discord ID | **Text** (not Number, which corrupts long IDs) | Yes, `/linkall` or `/linkmember` fills it in |
| | Discord Name | Text | Optional, `/linkall` writes each person's Discord name here |
| | Link Notes | Text | Optional, `/linkall` explains here how each row was matched, or why it wasn't |
| | Lead | Checkbox | Optional, tick it to let someone assign tasks |
| **Sprints** | A `Dates` date range, or a status with a `Current` option | Date or Status | Yes. With dates, the sprint that includes today is the current one |

Every status in Notion's **Complete** group counts as finished. **For Review** shouldn't be in it.

**A program can have its own database.** VFD and Evair each have their own Tasks and Sprints, listed in `programDatabases` in [`bot.config.ts`](bot.config.ts). They need the same columns, except **Program**. The bot shows everything together, and creates each task where its program keeps them. If it can't open one of them, it carries on without it, and `npm run check` says why.

The VFS databases are already set up this way. They also have a **Deadline Health** formula on Tasks and an **On-Time Rate** formula on the Discord ID database. Both use Completed On and Team Member.

### 2. Create the Discord bot

1. Make a Discord account with the team email and turn on two-factor authentication for it. Signed in as that account, create a Team on the [Teams page](https://discord.com/developers/teams). Then invite current members' own accounts as **Admin**. A Team has exactly one owner, and only the owner can hand it over, so the owner should be the account that never leaves.
2. On the [Applications page](https://discord.com/developers/applications), click **New Application** and choose that Team, **not Personal**. If you already made the app under your own account, use **General Information > Transfer App to Team**.
3. Optional, for Deep View as an Activity: open **OAuth2**, click **Reset Secret** under Client Secret, and keep it for setup. You can skip this and add it later.
4. Open **Bot** and turn off **Public Bot**, so only Team members can add it to servers. Turn on **Server Members Intent**, which `/linkall` needs to read the member list, and click **Save Changes**. Then click **Reset Token** and copy the token.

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

Paste the two tokens when asked, and the client secret if you have one. Setup then:

1. gives you the link to invite the bot, and finds your server and databases,
2. checks Notion and `bot.config.ts`,
3. shows which Cloudflare account you're logged in to and asks before deploying. Answer **n** if it isn't the team account, and it logs you out and opens the Cloudflare login,
4. deploys the Worker, saves the tokens as Cloudflare secrets, registers the commands, and connects Discord to the Worker.

The first time an account deploys, Cloudflare may say it needs a `workers.dev` subdomain. Setup gives you a link to the Workers & Pages page. Opening it sets one up.

Setup also writes everything to `.env` on your computer. Save that file in the team's password manager, then you can delete it.

### 5. Turn it on in Discord

1. Add a row to the Discord ID database for each person, with their name and their **Notion User**. Leave **Discord ID** empty.
2. Run `/linkall`. It links every row whose name matches exactly one person's name in the server, and writes what it found in **Discord Name** and **Link Notes**:
   - It tries each member's server nickname, display name and username. Capitals, accents, punctuation and tags like `(Uplift)` or `| Uplift` are ignored.
   - It never changes a row that's already linked, and never links a row when the match isn't certain. Two members with the same name, two rows with the same name, or no match at all are written in **Link Notes** instead.
   - It updates up to 35 rows at a time. If there are more, click **Continue**. Running it again is safe, and only changes what's different.
3. Sort out the rest with `/linkmember`: pick the person, then their row. Unlinked people are listed first. You can also ask people to set their server nickname to their name in Notion, then run `/linkall` again. If someone who isn't linked clicks the button, the bot tells them to ask an admin.
4. Run `/deploydashboard` in the channel where you want the dashboard, then pin the message. It has two buttons, **Legacy View** and **Deep View**. Everyone sees them, but each person only ever sees their own tasks. If you posted a dashboard before Deep View existed, post a new one and delete the old one.

You don't tell the bot about channels: it posts the dashboard wherever you run `/deploydashboard`. If that channel or its category is private, give the bot's role **View Channel**, **Send Messages** and **Embed Links** there. Do the same in each brief's channel.

### 6. Set up the weekly briefs

1. In Discord, turn on **User Settings > Advanced > Developer Mode**. Then right-click each sub-team's channel and choose **Copy Channel ID**.
2. In [`bot.config.ts`](bot.config.ts), paste each ID into its brief's `channel`, and set `days` and `time`. A brief with no channel is off. The comments in the file explain every option, including which parts to show and whether to notify people with late tasks.
3. Run `npm run check`. It confirms each channel is in your server and each program exists in Notion.
4. Push the change to GitHub, or run `npm run deploy`. See [Updating the bot](#updating-the-bot).
5. In Discord, run `/previewbrief` to see a brief privately. Add `post: True` to post it to its channel now.

Each brief shows:

- open tasks that are late,
- tasks due in the next 7 days,
- how many open tasks each person has,
- what was finished in the last 7 days.

Linked people show as Discord names, but nobody gets a notification unless you set `pingPeople: true`.

## Deep View

Deep View is the full task board: every open task in the current sprint as a table, with search, filters (late, due this week, each program), sorting, a status menu on each row, and checkboxes to mark several done or move them to another status at once. **All sprints** at the top also shows open tasks left over from earlier sprints, or not in any sprint, each labelled with its sprint. It works on phones too.

`deepView` in [`bot.config.ts`](bot.config.ts) decides what the **Deep View** button opens.

### `"link"`: a private web page (works now)

Clicking **Deep View** gives you a private reply with an **Open Deep View** button. It opens the board in your browser, or in Discord's built-in browser on a phone. There's no sign-in: the Worker signs each link for the person who clicked, so the link already says who you are.

- A link works for 60 minutes. After that, click **Deep View** again.
- Anyone you forward a link to can see and change your tasks until it expires, so don't share it.
- Resetting the Discord bot token cancels every link at once.

### `"activity"`: inside Discord (after Discord verifies the app)

The same page opens inside Discord as an Activity, and Discord says who you are after a one-time **Authorize** click. Until Discord verifies the app, an Activity can only be opened by the developer Team and up to 50 **App Testers**, and only in servers with fewer than 25 members. So keep `deepView: "link"` until the app is verified. To set it up, in the [Developer Portal](https://discord.com/developers/applications), open the app:

1. **OAuth2:** copy the **Client Secret** (Reset Secret if you don't have it) and run `npm run setup` to save it. Under **Redirects**, add `https://127.0.0.1`. Discord requires one, but the Activity never uses it.
2. **Installation:** make sure **Guild Install** is ticked.
3. **Activities > Settings:** tick **Enable Activities**. Under **Supported Platforms**, tick desktop, iOS and Android. Discord creates a **Launch** command for the Activity by itself.
4. **Activities > URL Mappings:** add one mapping. Prefix `/`, target your Worker's address without `https://`, followed by `/deep`, for example `notion-task-bot.tamuvfs.workers.dev/deep`.
5. **General Information:** set **Terms of Service URL** to `https://<your Worker>/terms.html` and **Privacy Policy URL** to `https://<your Worker>/privacy.html`. The bot serves both pages. Their text is in [`web/legal/`](web/legal), so read it and edit it if anything's wrong.
6. **App Testers:** add anyone who should try it before verification. In a server with fewer than 25 members, or a DM, open the **App Launcher** (the rocket icon) and pick the app.
7. **App Verification:** submit the app. The Team owner verifies their identity, and Discord reviews the app. See [HANDOVER.md](HANDOVER.md#deep-view-as-a-discord-activity) for what that ties to the owner.
8. Once Discord has verified it, set `deepView: "activity"` in `bot.config.ts` and push. The **Deep View** button then opens the Activity in the channel. The link version keeps working if you ever switch back.

## Updating the bot

Changing `bot.config.ts` or the code means uploading the new version to Cloudflare. Your tokens stay saved in Cloudflare either way.

**Automatically, from GitHub (recommended).** Every push to `main` runs the tests and deploys, so you can edit `bot.config.ts` on github.com and the bot updates itself in about two minutes. To turn it on once:

1. In Cloudflare, signed in as the team account, go to **Manage Account > Account API Tokens > Create Token** and use the **Edit Cloudflare Workers** template. If you only see **My Profile > API Tokens**, make it there while signed in as the team account. Either way, it doesn't depend on any one person.
2. In the GitHub repo, go to **Settings > Secrets and variables > Actions** and add two secrets:
   - `CLOUDFLARE_API_TOKEN`: the token from step 1.
   - `CLOUDFLARE_ACCOUNT_ID`: shown on the Workers & Pages page.
3. Check the **Actions** tab after your next push. A red ❌ means the tests or `bot.config.ts` had a problem, and nothing was deployed. Click it to see why.

**By hand.** `git pull`, then `npm run deploy`. This runs the tests first. It needs `npm install`, and `wrangler login` as the team Cloudflare account.

## Assigning tasks

Leads can create tasks for anyone in the Discord ID database who has a **Notion User**. Someone is a lead if either is true:

- They have one of the Discord roles in `leads.roles` in [`bot.config.ts`](bot.config.ts), by name or ID.
- **Lead** is ticked on their row of the Discord ID database.

The bot checks this on every request, so removing the role or the tick takes effect straight away. [The guide](docs/howto.md#7-for-leads-assign-tasks) explains the Assign tab, `/quickadd` and `/bulkadd`. Behind the scenes:

- **Assigned By** records the lead. **Undo** works for 10 minutes and moves the tasks to Notion's trash.
- People in the lead's own programs are listed first. A program comes from a person's Discord roles: the role with the program's name, or the roles in `leads.programRoles`. Someone who isn't linked to Discord is listed under the other programs, so `/linkall` improves this.
- The Notion connection needs **Insert content** turned on.

## Program view

The **Program** tab in Deep View shows leads every task in their programs, and lets them change who's responsible, who's helping, its deadline, status and sprint. [The guide](docs/howto.md#8-for-leads-see-your-whole-program) explains how to use it. Behind the scenes:

- A lead sees the programs their Discord roles put them in, the same way the Assign tab does. If someone is an ordinary member of a second program, they can see and change that program's tasks too.
- Roles in `leads.allPrograms` in [`bot.config.ts`](bot.config.ts) see every program, and tasks with no program.
- Tasks another program marked as **Supporting** theirs show up too, but only to look at.
- A lead with no matching role sees no tasks, even if **Lead** is ticked in Notion.
- The bot checks the task's program on every change. **Undo** works for 10 minutes.
- **Show finished** covers the current sprint, or the last 30 days under **All sprints**.

## Commands

[The guide](docs/howto.md#all-commands) lists every command. `/howto`, `/deepview`, `/quickadd` and `/bulkadd` are visible to everyone, though the last two only work for leads. The rest need **Manage Server**. Discord only allows lowercase command names.

The guide is published at `/howto/` on the Worker, because this repo is private and members can't read it on GitHub. That page is public, so keep names and private details out of it.

If an update adds or changes a slash command, the bot registers it in your server within 15 minutes. You don't need to run setup again.

## Everyday jobs

| Job | How |
|---|---|
| Someone joins | Add a row to the Discord ID database with their name and Notion User, then `/linkall` or `/linkmember` |
| Someone leaves | Delete their row in the Discord ID database |
| Add or change a weekly brief | Edit `briefs` in `bot.config.ts`, then push |
| Rename a Notion column | Rename it in the `notion` section of `bot.config.ts` too, then push |
| Add a program | Add the option to **Program** in Notion, and a brief for it in `bot.config.ts` |
| Give a program its own database | Copy the VFD Tasks and Sprints databases, connect them to the bot, then add them to `programDatabases` in `bot.config.ts` |
| Move the dashboard | `/deploydashboard` in the new channel, then delete the old message |
| Check for problems | `npm run check` (needs `.env`) |
| Watch errors live | `npm run logs`, or the Worker's **Logs** tab in Cloudflare |
| Change a token, the server or a database | `npm run setup` |

## How it works

- Discord sends each click and command to the Worker, which answers "thinking…" straight away and finishes the Notion work in the background.
- Every 15 minutes the Worker:
  - posts any brief whose time falls in the last 15 minutes,
  - fills in **Completed On** for tasks finished in Notion itself, and clears it for reopened tasks,
  - fills in **Team Member** from **RE**.

  It makes at most 22 changes per run because of Cloudflare's free-plan limit, so a big backlog catches up over a few runs. It doesn't update **Team Member** when a task is reassigned. Change that by hand.
- The task card shows 7 tasks per page, because Discord allows 40 buttons, menus and text blocks per message. Use ◀ ▶ for more. **Mark several done** lists the tasks on the current page, up to Discord's limit of 10 checkboxes.
- Deep View is a static page in `web/`, built into `public/` before every deploy and served by Cloudflare for free. It asks the Worker's API under `/deep/api/` for your tasks, and changes at most 15 tasks per request (10 in the Program tab), sending more in turns.
- Briefs and task lists only include tasks in the current sprint: the one whose dates include today, or the one marked **Current** if none do. A brief's "finished" list includes any task with a recent **Completed On** date.
- The free plan allows 100,000 requests a day, shared with any other Workers on the account. This bot uses a few per click, and about 100 a day on its own.
- Commands only exist in your server, and the Worker ignores clicks from anywhere else.

## Development

```sh
npm test            # no credentials needed
npm run typecheck
npm run dev         # local Worker; builds Deep View first and reads settings from .env
```

To try Deep View locally, run `npm run dev` and open `http://localhost:8787/deep/#t=<link token>`. Get a token by clicking **Deep View** in Discord and copying everything after `#t=` from the link.

| File | What it does |
|---|---|
| `bot.config.ts` | Settings |
| `src/notion.ts` | Talks to Notion |
| `src/interactions.ts` | Handles clicks and commands |
| `src/dashboard.ts` | Builds the dashboard and the Legacy View card |
| `src/deep.ts` | Deep View's private links, Activity sign-in and API |
| `web/` | The Deep View page, and the terms and privacy pages |
| `src/assign.ts` | Who is a lead, and creating tasks |
| `src/quickadd.ts` | `/quickadd` and `/bulkadd` |
| `src/parse.ts` | Reads pasted task lists, for the page and `/bulkadd` |
| `docs/howto.md` | The members' guide, published at `/howto/`, where each `##` heading is a tab. Update it when a command or screen changes |
| `src/howto.ts` | `/howto` |
| `src/linkall.ts` | `/linkall` |
| `src/brief.ts` | Weekly briefs |
| `src/sync.ts` | The 15-minute housekeeping |
| `src/index.ts` | The schedule |
| `scripts/setup.ts` | Setup and check |
