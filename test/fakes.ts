/** A pretend Notion and Discord, so tests run the real code without the internet. */

export const TASKS_DB = "a".repeat(32);
export const ROSTER_DB = "b".repeat(32);
/** A program with its own database, once a test turns it on with addVfd() */
export const VFD_DB = "c".repeat(32);

const text = (value: string) => (value ? [{ plain_text: value }] : []);

const STATUS = {
  type: "status",
  status: {
    options: [
      { id: "s1", name: "To Do" },
      { id: "s2", name: "In Progress" },
      { id: "s3", name: "Done" },
      { id: "s4", name: "Cancelled" },
    ],
    groups: [
      { name: "To-do", option_ids: ["s1"] },
      { name: "In progress", option_ids: ["s2"] },
      { name: "Complete", option_ids: ["s3", "s4"] },
    ],
  },
};

export function taskPage(
  id: string,
  name: string,
  options: { deadline?: string; assignee?: string; status?: string; completedOn?: string; teamMember?: string[]; program?: string; sprints?: string[] } = {},
) {
  return {
    id,
    parent: { type: "data_source_id", data_source_id: "tasks" },
    properties: {
      Name: { type: "title", title: text(name) },
      Status: { type: "status", status: { name: options.status ?? "To Do" } },
      Assignee: { type: "people", people: [{ id: options.assignee ?? "u1" }] },
      Program: { type: "select", select: { name: options.program ?? "Uplift" } },
      Deadline: { type: "date", date: options.deadline ? { start: options.deadline } : null },
      "Completed On": { type: "date", date: options.completedOn ? { start: options.completedOn } : null },
      "Team Member": { type: "relation", relation: (options.teamMember ?? []).map((id) => ({ id })) },
      Sprint: { type: "relation", relation: (options.sprints ?? ["sprint-now"]).map((id) => ({ id })) },
    },
  };
}

/** A task in VFD's own database, which says RE and has teams, helpers and more statuses. */
export function vfdPage(
  id: string,
  name: string,
  options: { re?: string; helpers?: string[]; status?: string; team?: string; subteam?: string; supporting?: string[]; deadline?: string; completedOn?: string; subtasks?: string; partOf?: string; sprints?: string[] } = {},
) {
  const people = (ids: string[]) => ({ type: "people", people: ids.map((id) => ({ id })) });
  return {
    id,
    parent: { type: "data_source_id", data_source_id: "vfd" },
    properties: {
      Name: { type: "title", title: text(name) },
      Status: { type: "status", status: { name: options.status ?? "To Do" } },
      RE: people(options.re === "" ? [] : [options.re ?? "u1"]),
      Contributors: people(options.helpers ?? []),
      Team: { type: "select", select: options.team ? { name: options.team } : null },
      Subteam: { type: "multi_select", multi_select: options.subteam ? [{ name: options.subteam }] : [] },
      Supporting: { type: "multi_select", multi_select: (options.supporting ?? []).map((name) => ({ name })) },
      Deadline: { type: "date", date: options.deadline ? { start: options.deadline } : null },
      "Completed On": { type: "date", date: options.completedOn ? { start: options.completedOn } : null },
      "Team Member": { type: "relation", relation: [] },
      Sprint: { type: "relation", relation: (options.sprints ?? ["vfd-now"]).map((id) => ({ id })) },
      "Subtasks Done": { type: "formula", formula: { type: "string", string: options.subtasks ?? "" } },
      "Part Of": { type: "formula", formula: { type: "string", string: options.partOf ?? "" } },
    },
  };
}

export function rosterPage(id: string, name: string, discordId: string, user = "u1") {
  return {
    id,
    properties: {
      Name: { type: "title", title: text(name) },
      "Notion User": { type: "people", people: user ? [{ id: user }] : [] },
      "Discord ID": { type: "rich_text", rich_text: text(discordId) },
    },
  };
}

export class FakeNotion {
  requests: { method: string; path: string; body: any }[] = [];
  sources: Record<string, any> = {
    tasks: {
      Name: { type: "title" },
      Status: STATUS,
      Assignee: { type: "people" },
      Program: { type: "select", select: { options: [{ name: "Uplift" }, { name: "A3M" }] } },
      Sprint: { type: "relation", relation: { data_source_id: "sprints" } },
      "Team Member": { type: "relation", relation: { data_source_id: "roster" } },
      Deadline: { type: "date" },
      "Completed On": { type: "date" },
      "Assigned By": { type: "rich_text" },
    },
    roster: { Lead: { type: "checkbox" }, Name: { type: "title" }, "Notion User": { type: "people" }, "Discord ID": { type: "rich_text" } },
    sprints: {
      "Sprint name": { type: "title" },
      "Sprint status": { type: "status", status: { options: [{ name: "Current" }, { name: "Past" }] } },
    },
  };
  rows: Record<string, any[]> = {
    tasks: [
      taskPage("t-none", "No deadline"),
      taskPage("t-late", "Late [one]", { deadline: "2020-01-01" }),
      taskPage("t-soon", "Later", { deadline: "2999-01-01T10:00:00.000-05:00" }),
      taskPage("t-other", "Someone else's", { assignee: "u9" }),
    ],
    roster: [rosterPage("r1", "Sam", "42"), rosterPage("r2", "Alex", "", "u2")],
    sprints: [
      {
        id: "sprint-now",
        properties: { "Sprint name": { type: "title", title: text("Sprint 4") }, "Sprint status": { type: "status", status: { name: "Current" } } },
      },
    ],
  };

  addVfd(rows: any[] = []) {
    const sprint = (id: string, name: string, start: string, end: string) => ({
      id,
      properties: { "Sprint name": { type: "title", title: text(name) }, Dates: { type: "date", date: { start, end } } },
    });
    const options = (...names: string[]) => ({ options: names.map((name) => ({ name })) });
    this.sources.vfd = {
      Name: { type: "title" },
      Status: {
        type: "status",
        status: {
          options: [["v1", "To Do"], ["v2", "In Progress"], ["v3", "Blocked"], ["v4", "For Review"], ["v5", "Done"]].map(([id, name]) => ({ id, name })),
          groups: [
            { name: "To-do", option_ids: ["v1"] },
            { name: "In progress", option_ids: ["v2", "v3", "v4"] },
            { name: "Complete", option_ids: ["v5"] },
          ],
        },
      },
      RE: { type: "people" },
      Contributors: { type: "people" },
      Team: { type: "select", select: options("SUAS", "VPP") },
      Subteam: { type: "multi_select", multi_select: options("Structures", "Avionics & Propulsion", "Autonomous Flight Software") },
      Supporting: { type: "multi_select", multi_select: options("Uplift", "A3M") },
      Sprint: { type: "relation", relation: { data_source_id: "vfd-sprints" } },
      "Team Member": { type: "relation", relation: { data_source_id: "roster" } },
      Deadline: { type: "date" },
      "Completed On": { type: "date" },
      "Assigned By": { type: "rich_text" },
      "Subtasks Done": { type: "formula" },
      "Part Of": { type: "formula" },
    };
    this.sources["vfd-sprints"] = { "Sprint name": { type: "title" }, Dates: { type: "date" } };
    this.rows.vfd = rows;
    this.rows["vfd-sprints"] = [
      sprint("vfd-old", "Sprint 0", "2020-01-01", "2020-01-14"),
      sprint("vfd-now", "Winter break", "2020-01-15", "2998-12-31"),
      sprint("vfd-next", "Sprint 1", "2999-01-01", "2999-01-14"),
    ];
  }
  /** Return everything at once, to count requests the way they really are */
  onePage = false;
  /** Lets a test make Notion refuse a new page. */
  refuse?: (body: any) => boolean;
  /** Lets a test pick which rows a query returns, by data source. */
  filters: Record<string, (row: any, body: any) => boolean> = {};

  handle = async (url: string, init?: RequestInit): Promise<Response> => {
    const path = url.replace("https://api.notion.com/v1/", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    this.requests.push({ method, path, body });
    const [kind, id, action] = path.split("/");
    if (kind === "databases") {
      const name = { [TASKS_DB]: "tasks", [ROSTER_DB]: "roster", ...(this.sources.vfd ? { [VFD_DB]: "vfd" } : {}) }[id];
      if (!name) return Response.json({ code: "object_not_found" }, { status: 404 });
      return Response.json({ data_sources: [{ id: name }] });
    }
    if (kind === "data_sources" && !action) return Response.json({ id, properties: this.sources[id] });
    if (kind === "data_sources") {
      let rows = this.rows[id];
      const wanted = body?.filter?.rich_text?.equals;
      if (wanted !== undefined) rows = rows.filter((r) => r.properties["Discord ID"].rich_text[0]?.plain_text === wanted);
      if (id === "tasks" || id === "vfd") rows = rows.filter((r) => this.matches(r, body?.filter));
      // One row per page, so pagination is always exercised
      const start = Number(body?.start_cursor ?? 0);
      if (this.onePage) return Response.json({ results: rows, has_more: false, next_cursor: null });
      const more = start + 1 < rows.length;
      return Response.json({ results: rows.slice(start, start + 1), has_more: more, next_cursor: more ? String(start + 1) : null });
    }
    if (kind === "pages" && method === "POST") {
      const id = (this.requests.filter((r) => r.method === "POST" && r.path === "pages").length).toString(16).padStart(32, "a");
      if (this.refuse?.(body)) return Response.json({ code: "validation_error" }, { status: 400 });
      return Response.json({ id });
    }
    if (kind === "pages" && method === "GET") {
      return Response.json([...this.rows.tasks, ...(this.rows.vfd ?? [])].find((row) => row.id === id));
    }
    return Response.json({});
  };

  /** Just enough of Notion's filter language for these tests. */
  matches(row: any, filter: any): boolean {
    if (!filter) return true;
    if (filter.and) return filter.and.every((f: any) => this.matches(row, f));
    if (filter.or) return filter.or.every((f: any) => this.matches(row, f)) || filter.or.some((f: any) => this.matches(row, f));
    const prop = row.properties[filter.property];
    if (filter.people?.contains) return prop.people.some((p: any) => p.id === filter.people.contains);
    if (filter.people?.is_not_empty) return prop.people.length > 0;
    if (filter.relation?.contains) return prop.relation.some((r: any) => r.id === filter.relation.contains);
    if (filter.multi_select?.contains) return prop.multi_select.some((o: any) => o.name === filter.multi_select.contains);
    if (filter.relation?.is_empty) return prop.relation.length === 0;
    if (filter.status?.does_not_equal) return prop.status.name !== filter.status.does_not_equal;
    if (filter.status?.equals) return prop.status.name === filter.status.equals;
    if (filter.select?.equals) return prop.select?.name === filter.select.equals;
    if (filter.date?.is_empty) return !prop.date;
    if (filter.date?.is_not_empty) return !!prop.date;
    if (filter.date?.on_or_after) return !!prop.date && prop.date.start >= filter.date.on_or_after;
    return true;
  }

  last(method: string, start: string) {
    return [...this.requests].reverse().find((r) => r.method === method && r.path.startsWith(start))?.body;
  }

  created() {
    return this.requests.filter((r) => r.method === "POST" && r.path === "pages").map((r) => r.body.properties);
  }

  updates() {
    return this.requests.filter((r) => r.method === "PATCH").map((r) => [r.path, r.body.properties]);
  }
}
