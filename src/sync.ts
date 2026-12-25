/**
 * Runs every 15 minutes. Catches up on changes made in Notion itself:
 * - "Completed On" is filled in when a task is finished, and cleared if it's reopened
 * - "Team Member" is filled in from whoever is responsible, so On-Time Rate can be worked out
 */

import type { Notion } from "./notion.ts";

// Cloudflare's free plan allows 50 outgoing requests per run; leave room for the lookups
export const MAX_UPDATES = 22;

export async function sync(
  notion: Notion,
  maxUpdates = MAX_UPDATES,
): Promise<{ completed: number; reopened: number; linked: number }> {
  const { boards, roster } = await notion.schemas();
  const counts = { completed: 0, reopened: 0, linked: 0 };
  let budget = maxUpdates;
  let byNotionUser: Map<string, string> | undefined;

  for (const { tasks: schema, teamMember } of boards) {
    const done = schema.statuses.filter((s) => s.isDone);

    if (budget > 0 && schema.completedOn && done.length) {
      const finished = await notion.query(
        schema.sourceId,
        {
          filter: {
            and: [
              { property: schema.completedOn, date: { is_empty: true } },
              { or: done.map((s) => ({ property: schema.status, status: { equals: s.name } })) },
            ],
          },
        },
        budget,
      );
      for (const page of finished.slice(0, budget)) {
        await notion.updatePage(page.id, { [schema.completedOn]: { date: { start: notion.today() } } });
        counts.completed++;
        budget--;
      }

      const reopened = await notion.query(
        schema.sourceId,
        {
          filter: {
            and: [
              { property: schema.completedOn, date: { is_not_empty: true } },
              ...done.map((s) => ({ property: schema.status, status: { does_not_equal: s.name } })),
            ],
          },
        },
        budget,
      );
      for (const page of reopened.slice(0, budget)) {
        await notion.updatePage(page.id, { [schema.completedOn]: { date: null } });
        counts.reopened++;
        budget--;
      }
    }

    if (teamMember && budget > 0) {
      if (!byNotionUser) {
        byNotionUser = new Map();
        for (const page of await notion.query(roster.sourceId)) {
          for (const person of page.properties[roster.notionUser]?.people ?? []) byNotionUser.set(person.id, page.id);
        }
      }
      const unlinked = await notion.query(schema.sourceId, {
        filter: {
          and: [
            { property: schema.assignee, people: { is_not_empty: true } },
            { property: teamMember, relation: { is_empty: true } },
          ],
        },
      });
      for (const page of unlinked) {
        if (budget <= 0) break;
        const members = new Set<string>();
        for (const person of page.properties[schema.assignee].people) {
          const rosterPage = byNotionUser.get(person.id);
          if (rosterPage) members.add(rosterPage);
        }
        if (!members.size) continue; // They aren't in the roster yet
        await notion.updatePage(page.id, { [teamMember]: { relation: [...members].map((id) => ({ id })) } });
        counts.linked++;
        budget--;
      }
    }
  }
  return counts;
}
