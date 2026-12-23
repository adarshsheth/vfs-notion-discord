# How to use the VFS task bot

Your tasks live in Notion. The bot lets you see and update them without leaving Discord, and lets leads hand out new ones. Whatever you change here changes in Notion straight away.

**Just here for your tasks?** Type `/deepview` in the Discord server, and read **Regular workflow**. You can skip everything else.

<!-- Each "## " heading below becomes a tab on the published page. -->

## Initial setup

> **You can almost certainly skip this.** It's done once, by one lead, when the bot is first added to a server. The VFS Business Team server already has the bot. Members never need to do any of this.

You need **Manage Server** in Discord, and permission to edit the team's databases in Notion.

### 1. Install the bot

Follow the setup section of the README in the bot's GitHub repo. It connects the bot to Discord and Notion and adds it to your server. This is the only technical part.

### 2. List everyone in Notion

In the Discord ID database, give each person a row with their full name and their **Notion User**. Leave **Discord ID** empty, because the bot fills it in.

### 3. Ask people to use their real name in Discord

Their server nickname should be their full name, spelled the way it is in Notion. That's how the bot matches people.

### 4. Link everyone

Run `/linkall`. It connects each person whose Discord name matches exactly one name in Notion, and leaves anything uncertain alone. If it shows **Continue**, press it to do the next batch.

Then look at the **Link Notes** column in Notion. It says why anyone was left out. Connect those people yourself with `/linkmember`.

### 5. Choose the leads

Leads can assign tasks. Someone is a lead if they have one of the lead roles in the bot's settings file, or if you tick **Lead** on their row in Notion.

### 6. Post the dashboard

Go to the channel where people should find their tasks, run `/deploydashboard`, and pin the message it posts.

### 7. Check that it works

Run `/deepview` yourself. If you see your own name and tasks, you're finished. Tell everyone to type `/howto`.

## Regular workflow

This is all most people need. Everything happens in **Deep View**, your own task board. Only you can see it.

### 1. Open your board

Type `/deepview` in the server, or press **Deep View** on the pinned task dashboard. The first time, Discord asks you to authorize the app.

If it says you're not linked yet, message a VFS officer. They only need to link you once.

### 2. See what's due

![Deep View, showing a list of tasks with programs, deadlines and statuses](howto/board.png)

The board opens on the current sprint, which is a set stretch of time with its own list of work. The soonest deadlines are at the top.

The colored bar shows how your tasks split up: red is late, yellow is due within 7 days, purple is due later, and grey has no deadline. Click **Late**, **This week**, **Later** or **No deadline** under it to see only those.

### 3. Start a task

Change its status to **In Progress** with the menu on its row, so your lead can see it's moving. Click the task's name to open it in Notion for the details.

### 4. Finish tasks

![Deep View with two tasks ticked and a Mark done button at the bottom](howto/done.png)

Tick each task you've finished, then press **Mark done** in the bar at the bottom. To move them to a different status instead, use **Move to…**

Finished tasks leave the board. If you mark one done by mistake, open it in Notion and change its status back.

### 5. Look beyond this sprint

Press **All sprints** at the top to also see unfinished tasks from other sprints, and tasks that aren't in any sprint. It's worth doing when a sprint ends, so nothing gets left behind.

### Finding things on a long list

| To do this | Do this |
|---|---|
| Find a task | Type in **Search tasks** |
| See one program | Click its name next to the search box |
| Sort the list | Click a column heading, and again to reverse it. On a phone, use the sort menu |
| Get the latest from Notion | Press **Refresh** |

### For leads: assign tasks

Leads also have an **Assign** tab at the top of Deep View. You can assign to anyone listed in Notion who has a Notion account, in any program.

![The Assign tab, with four tasks being filled in and a Create button](howto/assign.png)

1. Set the **Program**, **Deadline** and **Sprint** at the top. Every row uses these unless you change that row.
2. Type a task name and press **Enter** to go to the next row.
3. Click **Add people** and start typing a name. People in your programs come first, and everyone else is under **Other programs**.
4. If a task has two or more people, choose **One shared task** or **A copy each**.
5. Press **Create**. Nothing is saved to Notion until you do.

Made a mistake? Press **Undo** within 10 minutes to remove what you just created.

**Already have a list?** Press **Paste a list** and put one task on each line:

```
Order layup supplies @alex fri
Draft sponsor email @priya @sam jan 8
Run CFD on fuselage #VFD
```

- `@name` assigns it. A first name is enough if only one person has it.
- `#program` sets the program.
- A date at the end sets the deadline: `today`, `tomorrow`, `fri`, `jan 8`, `1/8` or `2027-01-08`.

If a name could mean two people, the bot marks that row so you can pick the right one.

### If something isn't working

| What you see | What to do |
|---|---|
| "You're not linked to Notion yet" | Ask a VFS officer to link you |
| A task is missing | Switch to **All sprints**. If it's still missing, check in Notion that you're the **Assignee** and that it isn't finished |
| The board is empty | You may have nothing open this sprint. Try **All sprints** |
| "Only leads can assign tasks" | Ask an officer for a lead role |
| A command doesn't show up | Restart Discord. Check you're in the VFS Business Team server, because the bot only works there for now |
| "Something went wrong" | Wait a minute and try again. If it keeps happening, tell an officer what you clicked |

## Additional features

> **All of this is optional.** The regular workflow already covers everything you need for your tasks. These are other ways to do the same things, plus a few commands for admins.

### Legacy View: your tasks as a Discord message

Press **Legacy View** on the task dashboard. You get a private message with your open tasks for the current sprint, late ones first.

- **Done** beside a task finishes it.
- **Mark several done** opens a pop-up with a checkbox for each task on that page.
- **Change a task's status…** lets you pick a task, then its new status.
- **Previous** and **Next** appear when you have more than 7 tasks.

### Adding tasks from the chat, for leads

These do the same job as the Assign tab.

- `/quickadd` adds one task. Only the task name is required. You can also give up to three people, a deadline and a program.
- `/bulkadd` opens a pop-up for up to 15 tasks, one per line, written the same way as in **Paste a list**.

Both create the tasks as soon as you submit, in the current sprint, with an **Undo** button that works for 10 minutes. `/bulkadd` skips any line where a name is unclear and tells you which.

### All commands

| Command | Who | What it does |
|---|---|---|
| `/howto` | Everyone | A short version of this guide |
| `/deepview` | Everyone | Opens your task board, like the **Deep View** button |
| `/quickadd` | Leads | Adds one task, like the **Assign** tab |
| `/bulkadd` | Leads | Adds up to 15 tasks from a list, like **Paste a list** in the Assign tab |
| `/linkall` | Admins | Connects everyone whose Discord and Notion names match |
| `/linkmember` | Admins | Connects one person by hand |
| `/deploydashboard` | Admins | Posts the task dashboard in the current channel |
| `/previewbrief` | Admins | Shows a weekly brief privately, or posts it to its channel now |

Everyone can see the lead commands, but they only work for leads. Command replies are private. The only things posted for everyone are the dashboard and a brief you choose to post.

## Automations

What the bot does without being asked, what will be automatic for new members, and what to do by hand when something doesn't work.

### Working today

| What | When |
|---|---|
| Fills in the date a task was finished, and clears it if the task is reopened | Every 15 minutes |
| Connects each task to its person in the Discord ID database, which keeps on-time rates correct | Every 15 minutes |
| Posts a weekly brief in a program's channel: what's late, what's due in the next 7 days, how much each person has, and what was finished | On the day and time set for that program, if its brief is turned on |

### Coming later: automatic onboarding

> **This isn't built yet.** It's the plan for new members. Until it's ready, use the manual steps below.

An officer marks an applicant as **Offered** on tamuvfs.org. Once the person accepts, the rest follows:

1. **They're added to Notion's lists.** The bot creates their row in the Discord ID database, and an onboarding task with a checklist for their role.
2. **They connect Discord.** One button on their welcome page adds them to the right servers, with their full name as their nickname.
3. **They press Get started.** They agree to the rules, and the bot gives them their roles and opens their channels.
4. **They join Notion.** They use the invite link on their welcome page. The bot looks for their email every 15 minutes, then links their Notion and Discord accounts.
5. **Their onboarding task appears.** It's assigned to them and shows up in `/deepview`. Steps the bot can see, like joining Discord, tick themselves.

### Adding a new member by hand, for now

1. Invite them to the Notion workspace, and to the Discord server.
2. Add their row in the Discord ID database, with their full name and **Notion User**.
3. Ask them to set their server nickname to their full name.
4. Run `/linkall`.
5. Give them their Discord roles.
6. Create their onboarding tasks in the **Assign** tab.

### When linking doesn't work

| Problem | What to do |
|---|---|
| Several people aren't linked | Run `/linkall`. It's safe to run again, because it never changes someone who's already linked |
| `/linkall` skipped someone | Read **Link Notes** on their row. Usually the names don't match, so fix the nickname and run `/linkall` again |
| Two people have the same name, or the names will never match | Use `/linkmember` to pick the Discord account and the Notion row yourself |
| Someone is linked to the wrong row | Run `/linkmember` with the right row. It replaces the old link |
| They're linked, but have no tasks | Check that **Notion User** is filled in on their row, and that they're the **Assignee** on their tasks |

Later, new members will also be able to fix their own link with a command, using a personal code from their welcome page.
