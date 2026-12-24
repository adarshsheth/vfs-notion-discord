/**
 * ─────────────────────────────────────────────────────────────────────────────
 *  BOT SETTINGS: edit this file to customise the bot.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Nothing secret goes here; tokens live in Cloudflare (see README). After you change
 * this file, commit and push it to GitHub. If auto-deploy is set up, the bot updates
 * itself within a couple of minutes. Otherwise run `npm run deploy`.
 *
 * Run `npm run check` to test your changes against Notion and Discord first.
 */

import type { BotConfig } from "./src/settings.ts";

const config: BotConfig = {
	/**
	 * The team's timezone, in Region/City form. Used for brief times, "today", and
	 * deciding when a task is late. Central time is "America/Chicago".
	 */
	timezone: "America/Chicago",

	/**
	 * What the dashboard's Deep View button opens: the full task board, with a table,
	 * filters and checkboxes.
	 *   "link"      A private link to the board in the browser, made for whoever
	 *               clicked. No sign-in. Works now.
	 *   "activity"  The same board inside Discord, as an Activity. Only switch to this
	 *               once Discord has verified the app: until then only the developer
	 *               team and App Testers can open it, and only in servers with fewer
	 *               than 25 members. See HANDOVER.md, "Deep View as an Activity".
	 */
	deepView: "activity",

	/**
	 * Who can create tasks for other people, and see a whole program's tasks, in Deep View. Anyone with one
	 * of these Discord roles can, and so can anyone with "Lead" ticked in the Notion
	 * Discord ID database.
	 *   roles         Role names (capitalisation doesn't matter) or role IDs. An ID keeps
	 *                 working if the role is renamed: with Developer Mode on, go to Server
	 *                 Settings > Roles, right-click the role > Copy Role ID.
	 *   programRoles  Which roles put someone in a program. The Assign tab lists people
	 *                 and programs that match the lead's own first. A program you leave
	 *                 out uses the role with the same name, so "Uplift" uses "uplift".
	 *                 It also decides which programs' tasks a lead sees in the Program tab.
	 *   allPrograms   Leads with one of these roles see every program in the Program tab.
	 */
	leads: {
		roles: ["Program Lead", "Leadership"],
		programRoles: {
			Business: ["Business Lead", "Business Partner"],
		},
		allPrograms: ["Leadership"],
	},

	/**
	 * The names of the columns the bot uses in your Notion databases. If you rename a
	 * column in Notion, rename it here too. Capitalisation doesn't matter.
	 */
	notion: {
		tasks: {
			status: "Status",
			assignee: "Assignee",
			sprint: "Sprint",
			program: "Program",
			deadline: "Deadline",
			completedOn: "Completed On",
			// Optional Text column: who assigned the task from Deep View
			assignedBy: "Assigned By",
		},
		discordIds: {
			notionUser: "Notion User",
			discordId: "Discord ID",
			// Optional Text columns that /linkall fills in, to help sort out mismatches
			discordName: "Discord Name",
			linkNotes: "Link Notes",
			// Optional Checkbox column: tick it to let someone assign tasks
			lead: "Lead",
		},
	},

	/**
	 * Weekly briefs: a summary of a sub-team's tasks, posted to a Discord channel on a
	 * schedule. Add, remove or copy entries as you like. A brief with no channel is off.
	 *
	 *   name      Shown as the brief's heading, and in /previewbrief.
	 *   programs  Which Program values to include, exactly as spelled in Notion.
	 *             Leave it out to include every program.
	 *   channel   The Discord channel ID. In Discord: User Settings > Advanced >
	 *             Developer Mode on, then right-click the channel > Copy Channel ID.
	 *   days      Which days to post: "Monday" … "Sunday". Several are fine.
	 *   time      When to post, 24-hour "HH:MM" in the timezone above. The bot checks
	 *             every 15 minutes, so it posts within 15 minutes of this time.
	 *
	 * Optional:
	 *   show          Which parts to include, in order. Default: all four.
	 *                 "late"     open tasks past their deadline
	 *                 "dueSoon"  open tasks due in the next lookAheadDays days
	 *                 "people"   how many open tasks each person has
	 *                 "finished" tasks completed in the last lookBackDays days
	 *   lookAheadDays Default 7.
	 *   lookBackDays  Default 7.
	 *   pingPeople    true to notify people who have late tasks. Default false: names
	 *                 are shown, but nobody gets a notification.
	 */
	briefs: [
		{name: "Uplift", programs: ["Uplift"], channel: "1584355627801780266", days: ["Monday"], time: "09:00"},
		{name: "A3M", programs: ["A3M"], channel: "", days: ["Monday"], time: "09:00"},
		{name: "Business", programs: ["Business"], channel: "", days: ["Monday"], time: "09:00"},
		{name: "VFD", programs: ["VFD"], channel: "", days: ["Monday"], time: "09:00"},
		{name: "Evair", programs: ["Evair"], channel: "", days: ["Monday"], time: "09:00"},
	],
};

export default config;
