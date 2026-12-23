# How to use the VFS task bot

Your tasks live in Notion. The bot lets you see and update them without leaving Discord, and lets leads hand out new ones. Whatever you change here changes in Notion straight away.

**In a hurry?** Type `/deepview` in the Discord server. That opens your task board, and most people never need anything else.

## Before you start

An admin has to connect your Discord account to your name in Notion once. If the bot says you're not linked yet, message a VFS officer.

It goes faster if your nickname in the server is your full name, spelled the way it is in Notion.

## Deep View: your task board

Open it with `/deepview`, or with the **Deep View** button on the task dashboard. The first time, Discord asks you to authorize the app. Only you can see your board.

![Deep View, showing a list of tasks with programs, deadlines and statuses](howto/board.png)

| To do this | Do this |
|---|---|
| Finish a task | Tick its box, then press **Mark done** in the bar at the bottom |
| Finish several at once | Tick each one, or the box at the top of the list to tick all of them, then press **Mark done** |
| Change to another status | Use the status menu on the task's row. For several at once, tick them and use **Move to…** |
| See only late tasks, or only this week's | Click **Late**, **This week**, **Later** or **No deadline** under the colored bar |
| See one program | Click its name next to the search box |
| Find a task | Type in **Search tasks** |
| Sort the list | Click a column heading. Click it again to reverse the order. On a phone, use the sort menu |
| Open a task in Notion | Click its name |
| Get the latest from Notion | Press **Refresh** |

**This sprint and All sprints.** A sprint is a set stretch of time with its own list of work. The board opens on the current one. Switch to **All sprints** to also see unfinished tasks from other sprints, and tasks that aren't in any sprint.

**The colored bar** shows how your tasks split up: red is late, yellow is due within 7 days, purple is due later, and grey has no deadline.

Finished tasks leave the board. If you mark one done by mistake, open it in Notion and change its status back.

## Legacy View: your tasks in Discord

Press **Legacy View** on the task dashboard. You get a private message with your open tasks for the current sprint, late ones first.

- **Done** beside a task finishes it.
- **Mark several done** opens a pop-up with a checkbox for each task on that page.
- **Change a task's status…** lets you pick a task, then its new status.
- **Previous** and **Next** appear when you have more than 7 tasks.

It does the same job as Deep View with fewer options. Use whichever you like.

## For leads: assigning tasks

You're a lead if you have one of the server's lead roles, or if **Lead** is ticked beside your name in Notion. You can assign tasks to anyone listed there who has a Notion account, in any program.

### The Assign tab

Leads see an **Assign** tab at the top of Deep View. It's the best choice for more than one task.

![The Assign tab, with four tasks being filled in and a Create button](howto/assign.png)

1. Set the **Program**, **Deadline** and **Sprint** at the top. Every row uses these unless you change that row.
2. Type a task name and press **Enter** to go to the next row.
3. Click **Add people** and start typing a name. People in your programs come first, and everyone else is under **Other programs**.
4. If a task has two or more people, choose **One shared task** or **A copy each**.
5. Press **Create**. Nothing is saved to Notion until you do.

Made a mistake? Press **Undo** within 10 minutes to remove what you just created.

### Pasting a list

Press **Paste a list** in the Assign tab, or use `/bulkadd`. Write one task per line:

```
Order layup supplies @alex fri
Draft sponsor email @priya @sam jan 8
Run CFD on fuselage #VFD
```

- `@name` assigns it. A first name is enough if only one person has it.
- `#program` sets the program.
- A date at the end sets the deadline: `today`, `tomorrow`, `fri`, `jan 8`, `1/8` or `2027-01-08`.

The bot never guesses between two people with the same name. The Assign tab marks that row so you can pick the right person, and `/bulkadd` skips that line and tells you.

### Which one to use

| Use | For |
|---|---|
| `/quickadd` | One task, without leaving the chat |
| `/bulkadd` | Up to 15 tasks from a list. They're created as soon as you submit |
| **Assign** tab | Any number of tasks, checked before you create them |

New tasks start as To Do. The two commands always put them in the current sprint.

## All commands

Type `/` in the server to see the ones you can use.

| Command | Who | What it does |
|---|---|---|
| `/howto` | Everyone | A short version of this guide |
| `/deepview` | Everyone | Opens your task board |
| `/quickadd` | Leads | Adds one task. Only the task name is required. You can also add up to three people, a deadline and a program |
| `/bulkadd` | Leads | Opens a pop-up where you type or paste a list of tasks |
| `/linkall` | Admins | Connects everyone whose Discord name matches their name in Notion |
| `/linkmember` | Admins | Connects one person by hand |
| `/deploydashboard` | Admins | Posts the dashboard, with the two View buttons, in the current channel |
| `/previewbrief` | Admins | Shows a weekly brief privately, or posts it to its channel now |

Everyone can see the lead commands, but they only work for leads. Replies to commands are private, so using one doesn't clutter the channel.

## What happens by itself

- **Weekly briefs.** Programs that have them turned on get a summary in their channel: what's late, what's due in the next 7 days, how much each person has, and what was finished.
- **Notion upkeep.** Every 15 minutes the bot fills in the date a task was finished and links tasks to the people doing them.

## If something isn't working

| What you see | What to do |
|---|---|
| "You're not linked to Notion yet" | Ask a VFS officer to link you |
| A task is missing | Switch to **All sprints**. If it's still missing, check in Notion that you're the **Assignee** and that it isn't finished |
| The board is empty | You may have nothing open this sprint. Try **All sprints** |
| "Only leads can assign tasks" | Ask an officer for a lead role |
| A command doesn't show up | Restart Discord. Check you're in the VFS Business Team server, because the bot only works there for now |
| "Something went wrong" | Wait a minute and try again. If it keeps happening, tell an officer what you clicked |
