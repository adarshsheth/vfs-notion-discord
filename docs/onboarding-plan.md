# VFS onboarding: one status change, everything else follows

Draft for discussion, December 22, 2026. Nothing here is built yet, apart from the parts of the Notion bot marked as existing.

## The idea

An officer moves an applicant to **Offered** on tamuvfs.org and picks their program, sub-team and role. That is the only manual step. The new member gets one email with one link, and that link walks them through Discord, Notion and training. Officers can see who is stuck and on what.

**tamuvfs.org is the source of truth.** Discord and Notion only ever receive what it decides. This matters because one person can be in several servers: a business lead who joins three servers should still get one onboarding task, for the right role.

## What the new member sees

1. **The offer email.** It has one button, **Accept your offer**, and a short preview of the steps so they know what's coming.
2. **Their welcome page** on tamuvfs.org, a checklist that saves their progress:
   - Confirm your full name and TAMU email.
   - **Connect Discord.** One click adds them to every server they need, with their nickname already set to their full name.
   - **Join Notion.** The page shows the invite and says which email to use. The step ticks itself once they've joined.
   - **Start your training.** The right training file for their role, with instructions.
3. **Discord.** At first they see only **#start-here**, with the rules, and **#resources**, with links to everything. They press **Get started**, tick that they've read the rules, and their channels appear.
4. **Notion.** An "Onboarding" task is waiting, with a checklist for their exact role. It also shows up in `/deepview`, which teaches them the task system by using it.

## How it works

![Flow chart: an officer sets the applicant to Offered, they accept, and Discord, Notion, progress tracking and training each follow](onboarding-flow.png)

To change the picture, edit [onboarding-flow.html](onboarding-flow.html) and take a new screenshot.

Two parts do the work:

| Part | Job |
|---|---|
| **tamuvfs.org** (Rails on Heroku) | Knows people, statuses and roles. Sends email, shows the welcome page, handles **Connect Discord** |
| **The existing bot** (Cloudflare) | Holds the Discord and Notion access. Gives roles, writes Notion rows and tasks, runs slash commands |

They talk over signed requests, so nobody else can call them. The site should do this from its own code when a status changes, not from a GitHub Actions workflow. Actions suits deploys, not events about individual people, and would put names in build logs.

## Changes from the original idea, and why

### "Connect Discord" instead of invite links

The original idea was a 48-hour invite for each server that gives the right roles. Discord does support that: an invite can carry roles, last up to 7 days and be limited to one use. But an invite has two problems:

- **We don't learn who used it.** Discord has no direct way to report which invite someone joined with, so we would be back to matching names.
- **It expires.** Someone who opens the email three days later is stuck.

With **Connect Discord**, the member approves once on Discord's own screen. We then know their Discord account for certain, and can add them to several servers at once with their nickname set. The link never goes stale, and nobody has to type their name correctly.

Invites stay as backups:

| Order | Way in | When it's used |
|---|---|---|
| 1 | Connect Discord | Normal case |
| 2 | One-use, 48-hour invite, made when they click, not when the email is sent | They don't want to approve the connection |
| 3 | Permanent invite with no access, from the settings file | Everything else is down |

All three lead to the same **Get started** button, which gives the roles. Someone who came through 2 or 3 enters the personal code from their welcome page first.

### A personal code instead of matching names

`/linkself` is a good idea, but matching on name alone isn't safe. Members can change their own nickname, so someone could name themselves after an officer, run the command, and get that person's tasks and lead permissions.

So the automatic path uses the connected Discord account and the Notion email. `/linkself` becomes the repair tool:

- It asks for the code from their welcome page.
- It checks that they've joined Notion with the email on file.
- If it works, it says what was linked.
- If it doesn't, it shows exactly what it found on each side, for example "Notion has no account for s•••@tamu.edu. Did you sign up with a different email?"

The existing `/linkall` stays for current members, run by an admin who can check the results.

### The rules pop-up

Discord's built-in onboarding questions only offer choices. They can't ask for text, so they can't collect a full name. They also require at least 7 default channels, 5 of them open for everyone to write in, which rules out "only rules and resources". The bot's own **Get started** button does what you described, and Connect Discord has already set the name.

Discord's separate rules screen can still be turned on in each server's settings.

### Notion invites can't be automated

Notion only lets software add people on its Enterprise plan. The realistic version is the workspace's shared invite link, shown on the welcome page to people who have accepted. The bot already checks in every 15 minutes, so it can notice when someone with the right email has joined as a member, then link them. Notion's member list leaves out guests, so people need to join as members.

### Accepting comes before access

I'd put the invites behind **Accept**, not in the offer email itself. Otherwise people who turn the offer down can still join the servers.

### School email for Notion

Ask people to use their **@tamu.edu** address for Notion. 98 of the 103 current members already do, so this changes little. There are two reasons:

- The bot can match the address on the application exactly, with no mistakes.
- If the Plus plan is Notion's free one for student organizations, Notion requires everyone to share the school's email domain. The five members on other addresses could then be a problem.

Personal email is still fine for everything else on tamuvfs.org.

## Discord servers

There are five. Today the bot is only in the Business server.

| Person | Joins |
|---|---|
| VFD member | VFD |
| UpLift member | UpLift |
| A3M organizer | A3M |
| Business Team member | Business |
| eVAIR member | eVAIR, and never A3M |
| Any program lead | Their own server, plus Business |

**Watch out for the eVAIR lead.** They're in the Business server with every other lead, so any channel there that discusses unpublished A3M rules or layouts has to be hidden from them.

The slash commands and Deep View only work in the Business server today. Most new members won't join that one, so the bot has to learn to work in all five. That is part of stage 1.

## The settings file

It lives in the tamuvfs.org repo. IDs only, no passwords or tokens.

```yaml
servers:
  business:
    id: "1475992254463213731"
    start_channel: "..."                      # where Get started lives
    backup_invite: "https://discord.gg/..."   # permanent, gives no access
  vfd:    { id: "...", start_channel: "...", backup_invite: "..." }
  evair:  { id: "...", start_channel: "...", backup_invite: "..." }
  uplift: { id: "...", start_channel: "...", backup_invite: "..." }
  a3m:    { id: "...", start_channel: "...", backup_invite: "..." }

# Roles are listed per server, by name or ID
programs:
  uplift:
    roles: { uplift: ["Mentor"] }
    training: uplift.md
    steps: [mentor_clearance]
    subteams:
      avionics: { roles: { uplift: ["AV"] } }
  evair:
    roles: { evair: ["Member"] }
    training: evair.md
    never: [a3m]                              # eVAIR competes in A3M
  a3m:
    roles: { a3m: ["Organizer"] }
    training: a3m.md

positions:
  lead:
    roles: { business: ["Program Lead"] }     # added to their own program's server too
    notion_lead: true                         # may assign tasks
    needs_second_approval: true
```

A check command should confirm that every server and role exists and that the bot is allowed to give each one, the same way `npm run check` does for the bot today.

**The eVAIR rule is worth building in.** Your onboarding file says eVAIR members must stay out of the A3M Discord, because they compete in it. The site should refuse that combination, not rely on someone remembering.

## The onboarding task in Notion

- The bot creates it once, when they accept, from a template for their program and role.
- It is visible to their lead straight away. It gets assigned to them once they've joined Notion, because Notion can't assign a task to someone without an account.
- Steps the system can see (Discord, Notion, rules) tick themselves. The rest are ticked by the member or their lead.
- It has a due date and a named buddy or lead to ask for help.

Example for an UpLift mentor: connect Discord, join Notion, read the rules, finish the essentials training, complete the clearance steps from the UpLift lead, meet your lead, attend your first session, finish the full training.

## The AI training

Jaden's files are strong: they teach, test and practise instead of handing over a document. To fit a whole incoming class, I'd change how they're delivered:

- **Split it in two.** Jaden estimates 3 to 5 hours in total. Ask for a short **essentials** version before the first meeting, covering VFS, their own program, their role and safety. The full version can follow over the first few weeks.
- **Give out the right file automatically**, behind a login. The leadership file has internal details, so it should only go to people in those roles.
- **Build every file from shared pieces:** one set of trainer instructions, one section per program, one per role. A fact changes in one place, then all the files are rebuilt.
- **Give facts an expiry date.** "8 teams have signed up" will be wrong within weeks. Dated facts should be flagged for review automatically.
- **Finish with their lead.** The trainer deliberately doesn't report on people, and I'd keep that. The member ticks it off, then has a short chat with their lead using the open questions the trainer collected.
- **Add the task system.** The current file says Discord is for assigning tasks and SharePoint holds files. It doesn't mention Notion, the bot or `/deepview`.

Later, the trainer could run on tamuvfs.org so nobody has to upload a file. That would cost money per person, so try the file version first.

## Other ideas to include

- **An officer view** on tamuvfs.org: each new member, which step they're on, and how long they've been stuck.
- **Automatic nudges** after a few days on the same step, then a note to their lead.
- **Moves and exits.** Changing someone's program or marking them inactive should update or remove their roles the same way. Otherwise access piles up every semester.
- **Batches.** Accept 40 people at once, and send in waves.
- **Current members.** Send everyone through the same welcome page once. 92 of the 101 people in Notion aren't linked to Discord yet, and this fixes it without name matching.
- **A trial person.** A test applicant who goes through everything, so changes can be checked before a real class arrives.

## Privacy and safety

- Keep emails, codes and application details on tamuvfs.org. Discord gets a name and roles, nothing else.
- Personal links and codes expire, and work for one person only.
- Lead and officer roles need a second officer's approval, because they allow assigning tasks to anyone.
- High school students in UpLift are **not** part of this system. It is for VFS members and mentors only.
- Every automatic change is logged, with who triggered it.

## Build order

Each stage is useful by itself, so we can stop or change direction after any of them.

| Stage | What gets built | Where | Done when |
|---|---|---|---|
| **0. Decide** | Answer the open questions. List servers, roles and channels. Set up **#start-here** and **#resources** | Discord | The settings file is filled in |
| **1. Discord access** | The bot works in all five servers. **Get started** button, rules, role giving, `/linkself` with codes | Bot | A test person gets exactly the right roles in two servers |
| **2. Welcome page** | Accept, checklist, Connect Discord, backup invites, offer email | tamuvfs.org | A test applicant goes from offer to Discord with no help |
| **3. Notion** | ID row and onboarding task on accept, automatic linking by email | Bot, called by the site | The task shows in `/deepview` for the right person |
| **4. Training** | Essentials version, shared pieces, download by role | tamuvfs.org | A new member finds the right file by themselves |
| **5. Running it** | Officer view, nudges, moves and exits, batches | Both | A small real group finishes, then everyone |

For **this coming semester**, stages 0 to 2 plus Jaden's files linked from the page would already remove most of the manual work. Stages 3 to 5 can follow once people are in.

### Check early, before building on them

1. **Adding a member through Connect Discord with a nickname**, in a test server. Discord documents it, but doesn't say how it interacts with its own rules screen.
2. **The bot's permissions.** It needs to join each server with Manage Roles, Manage Nicknames and Create Invite, and sit above the roles it gives. It has to be re-invited for this.
3. **Who pays for Notion Plus.** In Notion, a workspace owner can see this under **Settings > Billing**. I found no sign that Texas A&M provides Notion. The likelier answer is Notion's free plan for student organizations, because 103 people at the listed $10 each would be about $1,030 a month. If someone is paying, each new member adds to the bill, so find out before a new class joins.

## Settled

- There are five Discord servers: eVAIR, VFD, Business, A3M and UpLift. Program leads are also in Business.
- tamuvfs.org already has an Accept step, so onboarding starts there.
- Notion is on the Plus plan.

## Still open

1. **The tamuvfs.org code.** The website parts of this plan are based on the public site only. Repo access is coming, and stage 2 may change once I've read it.
2. **Server and role IDs** for the four servers the bot isn't in, and who can add it to each.
3. **Notion billing**, as above.
4. Does this cover general members, who join without applying, or only selected ones? If it does, which server do they join?
5. Who may set someone as a lead, and who approves it?
6. Is training required before someone gets access, or expected by a date? I'd suggest a date.
7. What must be finished before the first meeting?

## Sources

- Discord developer docs: [invites that give roles](https://docs.discord.com/developers/resources/channel), [adding members and onboarding limits](https://docs.discord.com/developers/resources/guild), [permission scopes](https://docs.discord.com/developers/topics/oauth2)
- Notion: [members and invite links](https://www.notion.com/help/add-members-admins-guests-and-groups), [Enterprise-only provisioning](https://www.notion.com/help/provision-users-and-groups-with-scim), [education plans](https://www.notion.com/help/notion-for-education), [member list](https://developers.notion.com/reference/get-users)
- Jaden's message and the President and Vice President onboarding file (December 22, 2026)
