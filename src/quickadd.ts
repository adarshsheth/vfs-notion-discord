/** /quickadd and /bulkadd: leads create tasks without leaving the chat. */

import { assignOptions, choicesFor, createTasks, leadStatus, MAX_NEW_TASKS, programChoices, subteamChoices } from "./assign.ts";
import type { AssignOptions } from "./assign.ts";
import { UserError } from "./config.ts";
import type { Env } from "./config.ts";
import { escapeMarkdown, linkText, shorten } from "./dashboard.ts";
import { MAIN, taskUrl } from "./notion.ts";
import type { Notion } from "./notion.ts";
import { matchPeople, parseDate, parseList, pickPerson, pickSubteam, plain, programWith } from "./parse.ts";

export const BULK_ADD_FORM = "taskbot:bulkadd";
const UNDO = "taskbot:undo:";
const UNDO_MINUTES = 10;
const BLURPLE = 0x5865f2;

interface NewTaskInput {
  name: string;
  people: string[];
  program: string;
  subteam?: string;
  sprintId: string;
  deadline: string;
}

/** The lead's row and menus, or an error they can read if they aren't a lead. */
async function leadContext(notion: Notion, env: Env, discordId: string) {
  const entry = await notion.findMember(discordId);
  if (!entry) throw new UserError("You're not linked to Notion yet. Ask a server admin to run `/linkall` or `/linkmember`.");
  const lead = await leadStatus(env, entry);
  if (!lead.isLead) throw new UserError("Only leads can assign tasks. Ask an admin for a lead role, or to tick **Lead** on your row in Notion.");
  const options = await assignOptions(notion, env, lead.roles);
  const mine = options.programs.filter((p) => p.mine);
  return {
    entry,
    options,
    program: mine.length === 1 ? mine[0].name : "",
  };
}

/** The current sprint where this program's tasks are kept. */
function currentSprint(program: string, options: AssignOptions): string {
  const board = options.programs.find((p) => p.name === program.split("/")[0])?.board ?? MAIN;
  return options.sprints.find((s) => s.current && s.board === board)?.id ?? "";
}

function readDate(text: string, today: string): string {
  const date = parseDate(text, today);
  if (!date) throw new UserError(`I can't read "${shorten(text, 40)}" as a date. Try \`fri\`, \`tomorrow\`, \`jan 8\` or \`1/8\`.`);
  return date;
}

function readProgram(text: string, options: AssignOptions): string {
  const choices = programChoices(options.programs);
  const program =
    choices.find((p) => plain(p) === plain(text)) ?? choices.find((p) => plain(p.split("/").at(-1)!) === plain(text));
  if (!program) {
    throw new UserError(`"${shorten(text, 40)}" isn't a program. Pick one of: ${options.programs.map((p) => p.name).join(", ")}.`);
  }
  return program;
}

function readSubteam(text: string, options: AssignOptions): string {
  const choices = subteamChoices(options.programs);
  const subteam = pickSubteam(text, choices);
  if (!subteam) throw new UserError(`"${shorten(text, 40)}" isn't a subteam.${choices.length ? ` Pick one of: ${choices.join(", ")}.` : ""}`);
  return subteam;
}

/** The private message after creating tasks. The links double as the list of what Undo removes. */
async function createAndReport(notion: Notion, context: Awaited<ReturnType<typeof leadContext>>, tasks: NewTaskInput[], skipped: string[]) {
  const { options } = context;
  const result = tasks.length ? await createTasks(notion, context.entry, tasks) : { created: [], problems: [] };
  const lines = result.created.map(({ index, id }) => {
    const task = tasks[index];
    const details = [
      task.people.map((p) => options.people.find((x) => x.id === p)?.name).join(", ") || "Not assigned",
      task.program.replace("/", ": "),
      task.subteam,
      task.deadline && `due ${task.deadline}`,
    ].filter(Boolean);
    return `[${linkText(shorten(task.name, 70))}](${taskUrl(id)})\n-# ${escapeMarkdown(shorten(details.join(", "), 60))}`;
  });
  const failed = [...skipped, ...result.problems.map(({ index, error }) => `${tasks[index].name}: ${error}`)];
  const count = result.created.length;
  const embeds = [];
  if (count) embeds.push({ title: `Created ${count} ${count === 1 ? "task" : "tasks"}`, description: lines.join("\n"), color: BLURPLE });
  if (failed.length) {
    embeds.push({
      title: `${failed.length} not created`,
      description: shorten(failed.map((line) => escapeMarkdown(shorten(line, 220))).join("\n"), 2000),
      color: 0xed4245,
    });
  }
  return {
    content: "",
    embeds,
    components: count
      ? [{ type: 1, components: [{ type: 2, style: 2, label: "Undo", custom_id: `${UNDO}${Date.now() + UNDO_MINUTES * 60_000}` }] }]
      : [],
  };
}

export async function quickAdd(notion: Notion, env: Env, discordId: string, given: Record<string, string | undefined>) {
  const context = await leadContext(notion, env, discordId);
  const { options } = context;
  const people = [given.person, given.person2, given.person3]
    .filter((value): value is string => !!value)
    .map((value) => {
      if (options.people.some((p) => p.id === value)) return value;
      // They typed a name without picking from the list
      const person = pickPerson(value, options.people);
      if (!person) throw new UserError(`No one matches "${shorten(value, 40)}". Pick a name from the list that pops up.`);
      if (person === "several") throw new UserError(`More than one person matches "${shorten(value, 40)}". Pick a name from the list that pops up.`);
      return person.id;
    });
  const subteam = given.subteam ? readSubteam(given.subteam, options) : undefined;
  // A program they typed stays, so a subteam it doesn't have is an error and not a surprise
  const program = given.program ? readProgram(given.program, options) : programWith(subteam, context.program, options.programs);
  return createAndReport(
    notion,
    context,
    [
      {
        name: given.task ?? "",
        people,
        program,
        subteam,
        sprintId: currentSprint(program, options),
        deadline: given.deadline ? readDate(given.deadline, options.today) : "",
      },
    ],
    [],
  );
}

/** The pop-up for /bulkadd. It has to open at once, so who's a lead is checked when it's sent. */
export function bulkAddForm() {
  const field = (id: string, label: string, description: string, input: object) => ({
    type: 18,
    label,
    description,
    component: { type: 4, custom_id: id, ...input },
  });
  return {
    custom_id: BULK_ADD_FORM,
    title: "Add several tasks",
    components: [
      field("list", `One task per line, up to ${MAX_NEW_TASKS}`, "@name for people, RE first. #program or #subteam. A date at the end.", {
        style: 2,
        required: true,
        max_length: 3000,
        placeholder: "Order layup supplies @alex fri\nDraft sponsor email @priya @sam jan 8\nRun CFD on fuselage #VFD",
      }),
      field("deadline", "Deadline for lines without one", "Optional, e.g. fri or jan 8", { style: 1, required: false, max_length: 30 }),
      field("program", "Program for lines without one", "Optional. Your own program if you lead just one.", {
        style: 1,
        required: false,
        max_length: 50,
      }),
    ],
  };
}

export function formValues(data: any): Record<string, string> {
  const values: Record<string, string> = {};
  for (const row of data?.components ?? []) {
    const input = row.component ?? row.components?.[0];
    if (input?.custom_id) values[input.custom_id] = String(input.value ?? "").trim();
  }
  return values;
}

export async function bulkAdd(notion: Notion, env: Env, discordId: string, form: Record<string, string>) {
  try {
    const context = await leadContext(notion, env, discordId);
    const { options } = context;
    const lines = parseList(form.list ?? "", options.people, programChoices(options.programs), options.today, subteamChoices(options.programs));
    if (!lines.length) throw new UserError("There were no tasks in that list.");
    if (lines.length > MAX_NEW_TASKS) {
      throw new UserError(`That's ${lines.length} tasks, and this takes ${MAX_NEW_TASKS} at a time. The Assign tab in \`/deepview\` has no limit.`);
    }
    const program = form.program ? readProgram(form.program, options) : context.program;
    const deadline = form.deadline ? readDate(form.deadline, options.today) : "";
    // Nobody gets to check the list first, so a line with an unclear name isn't guessed at
    const clear = lines.filter((line) => !line.notes.length);
    return await createAndReport(
      notion,
      context,
      clear.map((line) => {
        const where = line.program ?? programWith(line.subteam, program, options.programs);
        return {
          name: line.name,
          people: line.people,
          program: where,
          subteam: line.subteam,
          sprintId: currentSprint(where, options),
          deadline: line.deadline ?? deadline,
        };
      }),
      lines.filter((line) => line.notes.length).map((line) => `${line.name}: ${line.notes.join(". ")}`),
    );
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    // Give the text back, so a long list doesn't have to be typed again
    const text = shorten((form.list ?? "").replace(/```/g, "'''"), 1500);
    return { content: `⚠️ ${error.message}\n\nHere's your list, to copy:\n\`\`\`\n${text}\n\`\`\``, embeds: [], components: [] };
  }
}

/** Suggestions while typing a person or program: the lead's own first. */
export async function quickAddChoices(notion: Notion, env: Env, member: any, field: string, typed: string) {
  const options = await choicesFor(notion, env, member);
  if (!options) return []; // Not a lead
  if (field === "program") {
    return [...options.programs]
      .sort((a, b) => Number(b.mine) - Number(a.mine))
      .flatMap((p) => programChoices([p]).map((value) => ({ name: value.replace("/", ": ") + (p.mine && value === p.name ? " (your program)" : ""), value })))
      .filter((choice) => plain(choice.value).includes(plain(typed)))
      .slice(0, 25);
  }
  if (field === "subteam") {
    return subteamChoices([...options.programs].sort((a, b) => Number(b.mine) - Number(a.mine)))
      .filter((name) => plain(name).includes(plain(typed)) || pickSubteam(typed, [name]))
      .slice(0, 25)
      .map((name) => ({ name, value: name }));
  }
  const found = matchPeople(typed, options.people);
  return [...found.filter((p) => p.mine), ...found.filter((p) => !p.mine)].slice(0, 25).map((p) => ({
    name: shorten(p.name, 60) + (p.programs.length ? ` (${shorten(p.programs.join(", "), 30)})` : ""),
    value: p.id,
  }));
}

export const isUndo = (id: string) => id.startsWith(UNDO);

/** Trash the tasks this message says were created. The message is the bot's own and only the lead can see it. */
export async function undoAdd(notion: Notion, customId: string, message: any) {
  if (Date.now() > Number(customId.slice(UNDO.length))) {
    throw new UserError("It's too late to undo that. Delete the tasks in Notion instead.");
  }
  const text: string = message?.embeds?.[0]?.description ?? "";
  // linkText() takes the square brackets out of names, so a name can't fake one of these links
  const ids = [...text.matchAll(/\]\(https:\/\/www\.notion\.so\/([0-9a-f]{32})\)/g)].map((m) => m[1]).slice(0, MAX_NEW_TASKS);
  let removed = 0;
  for (const id of ids) {
    try {
      await notion.trashPage(id);
      removed++;
    } catch (error) {
      console.error("Couldn't undo a task", error);
    }
  }
  const failed = ids.length - removed;
  return {
    content:
      `Removed ${removed} ${removed === 1 ? "task" : "tasks"}. They're in Notion's trash.` +
      (failed ? ` ${failed} couldn't be removed, so delete them in Notion.` : ""),
    embeds: [],
    components: [],
  };
}
