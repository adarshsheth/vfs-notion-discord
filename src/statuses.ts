/**
 * Each task database has its own statuses. These match them up by name, so a list that mixes
 * databases can still offer one set of choices. Used by the bot and by the Deep View page.
 */

export interface StatusOption {
  id: string;
  name: string;
  isDone: boolean;
  /** Notion's colour for the option, e.g. "blue" */
  color?: string;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The status the Done buttons use: one called "Done", else the first finished one. */
export function doneStatus(statuses: StatusOption[]): StatusOption | undefined {
  return statuses.find((s) => s.isDone && same(s.name, "Done")) ?? statuses.find((s) => s.isDone);
}

/** One list from several databases: a status per name, the longest list's order, finished ones last. */
export function mergeStatuses(lists: StatusOption[][]): StatusOption[] {
  const merged: StatusOption[] = [];
  for (const list of [...lists].sort((a, b) => b.length - a.length)) {
    for (const status of list) if (!merged.some((s) => same(s.name, status.name))) merged.push(status);
  }
  return merged.sort((a, b) => Number(a.isDone) - Number(b.isDone));
}

/** What a status means in one database: itself, else the one with the same name there, else Done for a finished one. */
export function statusIn(own: StatusOption[], statusId: string, everywhere: StatusOption[][]): StatusOption | undefined {
  const exact = own.find((s) => s.id === statusId);
  if (exact) return exact;
  const wanted = everywhere.flat().find((s) => s.id === statusId);
  if (!wanted) return undefined;
  return own.find((s) => same(s.name, wanted.name)) ?? (wanted.isDone ? doneStatus(own) : undefined);
}
