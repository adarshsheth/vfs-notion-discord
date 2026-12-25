/** Reads pasted lines like "Order supplies @alex #uplift fri" into tasks. No DOM here, so it can be tested. */

export interface Person {
  id: string;
  name: string;
  programs: string[];
  mine: boolean;
}

export interface ParsedLine {
  name: string;
  people: string[];
  program?: string;
  subteam?: string;
  /** YYYY-MM-DD */
  deadline?: string;
  /** Things to check, e.g. a name nobody matches */
  notes: string[];
}

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DATE_AT_END = new RegExp(
  "(?:^|[\\s,;(-]+)(?:(?:due|by|on)\\s+)*(" +
    "\\d{4}-\\d{2}-\\d{2}|\\d{1,2}/\\d{1,2}|today|tomorrow|tmrw?|" +
    "(?:mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|" +
    "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?" +
    ")[\\s.,;)]*$",
  "i",
);

export const plain = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function iso(year: number, month: number, day: number): string | undefined {
  const date = new Date(Date.UTC(year, month, day));
  return date.getUTCMonth() === month && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : undefined;
}

/** "fri", "jan 8", "1/8", "tomorrow"… as YYYY-MM-DD. Days without a year are the next one coming up. */
export function parseDate(text: string, today: string): string | undefined {
  const word = text.trim().toLowerCase();
  const [year, month, day] = today.split("-").map(Number);
  const plus = (days: number) => new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
  if (word === "today") return plus(0);
  if (/^(tomorrow|tmrw?)$/.test(word)) return plus(1);
  const full = word.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (full) return iso(Number(full[1]), Number(full[2]) - 1, Number(full[3]));
  const next = (m: number, d: number) => {
    const thisYear = iso(year, m, d);
    return thisYear && thisYear >= today ? thisYear : (iso(year + 1, m, d) ?? thisYear);
  };
  const slash = word.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (slash) return Number(slash[1]) >= 1 && Number(slash[1]) <= 12 ? next(Number(slash[1]) - 1, Number(slash[2])) : undefined;
  const named = word.match(/^([a-z]{3})[a-z]*\.?\s+(\d{1,2})/);
  if (named && MONTHS.includes(named[1])) return next(MONTHS.indexOf(named[1]), Number(named[2]));
  const weekday = WEEKDAYS.indexOf(word.slice(0, 3));
  if (weekday >= 0) return plus((weekday - new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 7) % 7);
  return undefined;
}

/** People whose name fits what was typed, best first: the start of the full name, then the start of any word. */
export function matchPeople(query: string, people: Person[]): Person[] {
  const wanted = plain(query);
  if (!wanted) return people;
  const starts = people.filter((p) => plain(p.name).startsWith(wanted));
  const inside = people.filter((p) => !starts.includes(p) && ` ${plain(p.name)}`.includes(` ${wanted}`));
  return [...starts, ...inside];
}

/** The one person a typed name means: an exact first or full name wins, then the lead's own people. */
export function pickPerson(query: string, people: Person[]): Person | "several" | undefined {
  const found = matchPeople(query, people);
  const wanted = plain(query);
  const exact = found.filter((p) => plain(p.name) === wanted || plain(p.name).split(" ")[0] === wanted);
  for (const group of [exact, exact.filter((p) => p.mine), found, found.filter((p) => p.mine)]) {
    if (group.length === 1) return group[0];
  }
  return found.length ? "several" : undefined;
}

/** The subteam a tag means: #structures, the start of a name (#avionics), or its initials (#a&p, #afs). */
export function pickSubteam(tag: string, subteams: string[]): string | undefined {
  const squash = (text: string) => plain(text).replace(/ /g, "");
  const wanted = squash(tag);
  if (!wanted) return undefined;
  const initials = (name: string) => plain(name).split(" ").map((word) => word[0]).join("");
  const exact = subteams.find((s) => squash(s) === wanted || (wanted.length > 1 && initials(s) === wanted));
  const starts = wanted.length > 2 ? subteams.filter((s) => squash(s).startsWith(wanted)) : [];
  return exact ?? (starts.length === 1 ? starts[0] : undefined);
}

/** The program for a task with this subteam: the one chosen if it has it, or else the only one that does. */
export function programWith(subteam: string | undefined, chosen: string, programs: { name: string; subteams: string[] }[]): string {
  const having = programs.filter((p) => subteam && p.subteams.includes(subteam));
  return having.length !== 1 || having[0].name === chosen.split("/")[0] ? chosen : having[0].name;
}

export function parseLine(line: string, people: Person[], programs: string[], today: string, subteams: string[] = []): ParsedLine | undefined {
  // Bullets, numbering and checkboxes from meeting notes
  let text = line.replace(/^\s*(?:(?:[-*•–]|\d+[.)])\s+)?(?:\[[ xX]?\]\s*)?/, "").trim();
  if (!text) return undefined;
  const result: ParsedLine = { name: "", people: [], notes: [] };

  text = text.replace(/(^|\s)#([\p{L}\p{N}&]+)/gu, (whole, space, tag) => {
    // "VFD/SUAS" is a team in a program, and #suas is enough for it
    const program = programs.find((p) => plain(p) === plain(tag)) ?? programs.find((p) => plain(p.split("/").at(-1)!) === plain(tag));
    const subteam = program ? undefined : pickSubteam(tag, subteams);
    if (program) result.program = program;
    else if (subteam) result.subteam = subteam;
    else return whole;
    return space;
  });

  // "@Sam Lee" can be one to three words, so try the longest first
  const mention = /(^|[\s,(])@([\p{L}\p{N}'’.-]+(?:\s+[\p{L}\p{N}'’.-]+){0,2})/u;
  for (let match = text.match(mention); match; match = text.match(mention)) {
    const words = match[2].split(/\s+/);
    let used = 1;
    let person: Person | "several" | undefined;
    for (let count = words.length; count >= 1 && !person; count--) {
      person = pickPerson(words.slice(0, count).join(" "), people);
      used = count;
    }
    const typed = words.slice(0, used).join(" ");
    if (person === "several") result.notes.push(`More than one person matches @${typed}`);
    else if (!person) result.notes.push(`No one matches @${typed}`);
    else if (!result.people.includes(person.id)) result.people.push(person.id);
    const rest = text.slice(match.index! + match[1].length + 1).replace(new RegExp(`^(?:\\S+\\s*){${used}}`), "");
    text = `${text.slice(0, match.index!)} ${rest}`;
  }

  text = text.trim();
  const date = text.match(DATE_AT_END);
  const deadline = date && parseDate(date[1], today);
  if (date && deadline) {
    result.deadline = deadline;
    text = text.slice(0, date.index);
  }
  result.name = text.replace(/\s+/g, " ").replace(/^[\s,;:–-]+|[\s,;:–(-]+$/g, "");
  return result.name || result.people.length ? result : undefined;
}

export function parseList(text: string, people: Person[], programs: string[], today: string, subteams: string[] = []): ParsedLine[] {
  return text
    .split(/\r?\n/)
    .map((line) => parseLine(line, people, programs, today, subteams))
    .filter((line): line is ParsedLine => !!line);
}
