# How to use the VFS task bot

Your tasks live in Notion. The bot lets you see and update them from Discord, and every change is saved in Notion straight away.

**Just here for your tasks?** Type `/deepview` in Discord and follow **Regular workflow**. You can skip the other tabs.

<!--
Each "## " heading is a tab on the published page. "### 1. " headings become numbered steps.
"> [!CAUTION]" is a red alert and "> [!NOTE]" is a blue note.
-->

## Initial setup

> [!CAUTION]
> **Members: skip this tab.** One lead does this once, when the bot is first added to a server. The VFS Business Team server already has the bot.

You need **Manage Server** in Discord, and edit access to the team's databases in Notion.

### 1. Install the bot

Follow the setup section of the README in the bot's GitHub repo. This is the only technical part.

### 2. List everyone in Notion

Add a row for each person in the Discord ID database:

- **Name:** their full name
- **Notion User:** their Notion account
- **Discord ID:** leave it empty, the bot fills it in

### 3. Fix Discord nicknames

Ask everyone to set their server nickname to their full name, spelled as it is in Notion. That's how the bot matches people.

### 4. Link everyone

1. Run `/linkall`. If it shows **Continue**, press it.
2. Check the **Link Notes** column in Notion to see who was left out, and why.
3. Link those people yourself with `/linkmember`.

### 5. Choose the leads

Leads can assign tasks. Either one makes someone a lead:

- a lead role in Discord, as listed in the bot's settings file
- **Lead** ticked on their row in Notion

### 6. Post the dashboard

Run `/deploydashboard` in the channel where people should find their tasks, then pin the message.

### 7. Check that it works

Run `/deepview`. If you see your own name and tasks, you're done. Tell everyone to type `/howto`.

## Regular workflow

This is all most people need. It happens in **Deep View**, your private task board.

### 1. Open your board

Type `/deepview`, or press **Deep View** on the pinned dashboard. The first time, Discord asks you to authorize the app.

> [!CAUTION]
> **Says you're not linked yet?** Message a VFS officer. They only need to link you once.

### 2. See what's due

![Deep View, showing a list of tasks with programs, deadlines and statuses](howto/board.png)

The board shows the current sprint, soonest deadlines first. The bar at the top is color-coded:

- **Red:** late
- **Yellow:** due within 7 days
- **Purple:** due later
- **Grey:** no deadline

Click a label under the bar to see only those tasks.

If your list is long:

| To do this | Do this |
|---|---|
| Find a task | Type in **Search tasks** |
| See one program | Click its name next to the search box |
| Sort the list | Click a column heading. On a phone, use the sort menu |
| Get the latest from Notion | Press **Refresh** |

Small notes under a task's name tell you more:

| Note | What it means |
|---|---|
| **Helping** and a name | That person is responsible, and you're helping them. You can't change its status |
| **1 of 2 subtasks done** | It's split into smaller tasks, and this many are finished |
| **Part of** and a name | It's one of those smaller tasks |

> [!NOTE]
> **Every task has one person responsible for it.** That's the RE, short for responsible engineer. Every program uses the same name, even for tasks that aren't engineering. They mark it done, and their name is on its deadline.

### 3. Start a task

Set its status to **In Progress** with the menu on its row. Click its name to read the details in Notion.

### 4. Finish tasks

![Deep View with two tasks ticked and a Mark done button at the bottom](howto/done.png)

Tick what you've finished, then press **Mark done**. For a different status, use **Move to…**

> [!NOTE]
> **Marked one by mistake?** Finished tasks leave the board, so open it in Notion and change its status back.

### 5. Check other sprints

Press **All sprints** to see unfinished tasks from other sprints, or from no sprint. Do this when a sprint ends, so nothing gets left behind.

### 6. Troubleshooting

| What you see | What to do |
|---|---|
| "You're not linked to Notion yet" | Ask a VFS officer to link you |
| A task is missing | Try **All sprints**. Then check in Notion that you're its **RE**, or under **Contributors**, and that it isn't finished |
| The board is empty | You may have nothing open this sprint. Try **All sprints** |
| You can't tick a task | You're helping on it. Ask its RE, or a lead |
| "Only leads can assign tasks" | Ask an officer for a lead role |
| A command doesn't show up | Restart Discord, and check you're in the VFS Business Team server. The bot only works there for now |
| "Something went wrong" | Wait a minute and try again. If it keeps happening, tell an officer what you clicked |

### 7. FOR LEADS: assign tasks

Leads also have **Program** and **Assign** tabs in Deep View. Use **Assign** to create tasks. You can assign to anyone listed in Notion who has a Notion account, in any program.

![The Assign tab, with four tasks being filled in and a Create button](howto/assign.png)

1. Set **Program**, **Deadline** and **Sprint** at the top. They apply to every row you don't change. VFD lists its teams too, like **VFD: SUAS**. If the program has subteams, such as Structures, pick one of those as well.
2. Type a task name. Press **Enter** for the next row.
3. Click **Add people** and type a name. The first person is the RE, and anyone after them is helping. Click another name to put them in charge instead.
4. To give everyone their own task, choose **A copy each**.
5. Press **Create**. Nothing is saved until you do.

> [!NOTE]
> **Made a mistake?** Press **Undo** within 10 minutes to remove what you just created.

> [!NOTE]
> **When to use subtasks:** split a task in Notion when a piece has a different person or deadline. For anything smaller, a checklist inside the task is enough. Go one level deep, no further.

### FOR LEADS: paste a list

Press **Paste a list** in the Assign tab, and put one task on each line:

```
Order layup supplies @alex fri
Draft sponsor email @priya @sam jan 8
Run CFD on fuselage #VFD
```

| Write | To set |
|---|---|
| `@name` | Who it's for, the RE first. A first name is enough if only one person has it |
| `#program` | The program, or a team in it like `#suas` |
| `#subteam` | The subteam. The first word or the initials are enough: `#structures`, `#avionics` or `#a&p` |
| A date at the end | The deadline: `today`, `tomorrow`, `fri`, `jan 8`, `1/8` or `2027-01-08` |

If a name could mean two people, the bot marks that row so you can pick the right one.

### 8. FOR LEADS: see your whole program

The **Program** tab in Deep View shows everyone's tasks, not just yours.

![The Program tab, with tasks grouped by person and a bar showing how much each person has](howto/program.png)

If you're in several programs, switch between them with the buttons at the top, or see them all at once.

| To do this | Do this |
|---|---|
| See who's overloaded | Look at the bar beside each name. Longer means more tasks, and red means late |
| See who's free | Open **people with nothing open** under the list |
| Find tasks nobody has | Look under **Not assigned**, at the top of the list |
| Change one task | Click its name, then change who's responsible, who's helping, its deadline, status or sprint |
| Change several | Tick them, then use the bar at the bottom |
| Move tasks by dragging | Switch to **Board** and drag a card to another status |
| Look at it another way | Group by status, deadline, program, team or subteam, or show just one of them |
| See what got done | Tick **Show finished** |

> [!NOTE]
> **Changes save to Notion straight away.** Press **Undo** in the message that pops up to put it back.

Tasks marked **supported** belong to another program that listed yours under **Supporting** in Notion. You can see them, but only that program's leads can change them.

> [!CAUTION]
> **Your program is missing?** Programs come from your Discord roles. Ask an officer to add the right one.

## Additional features

> [!NOTE]
> **All of this is optional.** The regular workflow has everything you need for your tasks. These are other ways to do the same things, plus a few admin commands.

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

Only you see the replies. The exceptions are the dashboard, and a brief you choose to post. Everyone can see the lead commands, but they only work for leads.

### Legacy View: tasks as a Discord message

Press **Legacy View** on the dashboard for a private message with this sprint's tasks, late ones first.

| Press | To |
|---|---|
| **Done** | Finish that task |
| **Mark several done** | Tick tasks in a pop-up |
| **Change a task's status…** | Pick a task, then its new status |
| **Previous** and **Next** | See more, if you have over 7 tasks |

### For leads: add tasks from the chat

- `/quickadd` adds one task. Only the name is required. You can add the person responsible, up to two people helping, a deadline, a program and a subteam.
- `/bulkadd` opens a pop-up for a list of up to 15, written the same way as in **Paste a list**. It skips any line with an unclear name and tells you which.

> [!NOTE]
> **These create tasks as soon as you submit,** in the current sprint. **Undo** works for 10 minutes.

## Automations

### Working today

| What the bot does | When |
|---|---|
| Fills in the date a task was finished | Every 15 minutes |
| Connects each task to its RE, which keeps on-time rates correct | Every 15 minutes |
| Posts a program's weekly brief: late tasks, tasks due soon, each person's load, and what was finished | On that program's set day and time, if its brief is on |

### Adding a new member by hand

This is how to do it until automatic onboarding is ready.

1. Invite them to the Notion workspace and the Discord server.
2. Add their row in the Discord ID database, with their full name and **Notion User**.
3. Ask them to set their server nickname to their full name.
4. Run `/linkall`.
5. Give them their Discord roles.
6. Create their onboarding tasks in the **Assign** tab.

### When linking doesn't work

| Problem | What to do |
|---|---|
| Several people aren't linked | Run `/linkall`. It never changes someone who's already linked, so it's safe to repeat |
| `/linkall` skipped someone | Read **Link Notes** on their row. Usually you need to fix their nickname and run it again |
| Same name as someone else, or the names never match | Use `/linkmember` to pick the account and the row yourself |
| Linked to the wrong row | Run `/linkmember` with the right row. It replaces the old link |
| Linked, but no tasks | Check **Notion User** on their row, and that they're the **RE** on their tasks |

### Coming later: automatic onboarding

> [!CAUTION]
> **This isn't built yet.** It's the plan. For now, add new members by hand, as above.

An officer marks an applicant as **Offered** on tamuvfs.org. Once they accept:

1. **They're added in Notion.** The bot creates their row and an onboarding task with a checklist for their role.
2. **They connect Discord.** One button adds them to the right servers, with their full name as their nickname.
3. **They press Get started.** They agree to the rules, then get their roles and channels.
4. **They join Notion.** The bot finds their email within 15 minutes and links their accounts.
5. **Their onboarding task appears** in `/deepview`. The bot ticks off the steps it can check, like joining Discord.
