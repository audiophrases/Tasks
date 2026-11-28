// Google Tasks MCP server — Cloudflare Worker (stateless Streamable HTTP, JSON responses)
// Secrets: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, URL_SECRET
// Endpoint: https://<worker>.workers.dev/mcp/<URL_SECRET>

const API = "https://tasks.googleapis.com/tasks/v1";
const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

let cachedToken = null; // { value, expires }

async function accessToken(env) {
  if (cachedToken && cachedToken.expires > Date.now() + 60_000) return cachedToken.value;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Google token refresh failed: ${data.error || res.status} ${data.error_description || ""}`);
  cachedToken = { value: data.access_token, expires: Date.now() + data.expires_in * 1000 };
  return cachedToken.value;
}

async function gapi(env, method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: {
      authorization: `Bearer ${await accessToken(env)}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return {};
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google Tasks API ${res.status}: ${data.error?.message || JSON.stringify(data)}`);
  return data;
}

// Accepts "YYYY-MM-DD" or a full RFC 3339 timestamp. Google only keeps the date part.
function normDue(due) {
  if (!due) return undefined;
  return /^\d{4}-\d{2}-\d{2}$/.test(due) ? `${due}T00:00:00.000Z` : due;
}

const enc = encodeURIComponent;

// "?a=1&b=2" from the params that are set; "" if none.
function qs(params) {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
  return s ? `?${s}` : "";
}

// Cloudflare's free plan allows 50 outgoing requests per call; leave room for the token refresh and lookups.
const MAX_WRITES = 45;

// Google limits (https://developers.google.com/workspace/tasks/reference/rest/v1/tasks).
const MAX_TITLE = 1024;
const MAX_NOTES = 8192;

const NOTES_DESCRIPTION = "The task's details: the free text the Google Tasks app shows under the title as \"Details\"";

const TASK_FIELDS = {
  title: { type: "string" },
  notes: { type: "string", description: `${NOTES_DESCRIPTION}. Up to ${MAX_NOTES} characters.` },
  due: { type: "string", description: "Due date, YYYY-MM-DD" },
};

function checkLength(t) {
  if (t.title?.length > MAX_TITLE) throw new Error(`Title is ${t.title.length} characters; Google allows at most ${MAX_TITLE}.`);
  if (t.notes?.length > MAX_NOTES) throw new Error(`Details are ${t.notes.length} characters; Google allows at most ${MAX_NOTES}.`);
}

// Everything Google returns for a single task, without its internal fields.
function taskDetails(t) {
  return {
    id: t.id,
    title: t.title,
    notes: t.notes,
    due: t.due?.slice(0, 10),
    status: t.status,
    completed: t.completed,
    parent: t.parent ?? null,
    updated: t.updated,
    links: t.links?.length ? t.links : undefined,
    web_view_link: t.webViewLink,
    assigned_from: t.assignmentInfo?.surfaceType,
  };
}

// Google returns tasks unordered, with `position` ordering siblings. Rebuild what the Tasks app shows:
// top-level tasks in order, each with its subtasks nested in order.
function nestTasks(items) {
  const bySibling = (x, y) => (x.position < y.position ? -1 : x.position > y.position ? 1 : 0);
  const shown = new Set(items.map((t) => t.id));
  const view = (t) => ({
    id: t.id,
    title: t.title,
    notes: t.notes || undefined,
    due: t.due?.slice(0, 10),
    status: t.status,
    // Only set when the parent isn't in this result (e.g. a hidden completed parent).
    parent: t.parent && !shown.has(t.parent) ? t.parent : undefined,
  });
  const children = new Map();
  const top = [];
  for (const t of items) {
    if (t.parent && shown.has(t.parent)) children.set(t.parent, [...(children.get(t.parent) || []), t]);
    else top.push(t);
  }
  return top.sort(bySibling).map((t) => {
    const subtasks = (children.get(t.id) || []).sort(bySibling).map(view);
    return subtasks.length ? { ...view(t), subtasks } : view(t);
  });
}

const TOOLS = [
  {
    name: "list_tasklists",
    description: "List all of the user's Google Tasks lists (id and title).",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    run: async (env) => {
      const out = [];
      let pageToken;
      do {
        const q = new URLSearchParams({ maxResults: "100", ...(pageToken ? { pageToken } : {}) });
        const d = await gapi(env, "GET", `/users/@me/lists?${q}`);
        for (const l of d.items || []) out.push({ id: l.id, title: l.title, updated: l.updated });
        pageToken = d.nextPageToken;
      } while (pageToken);
      return out;
    },
  },
  {
    name: "create_tasklist",
    description: "Create a new Google Tasks list. Returns its id.",
    inputSchema: {
      type: "object",
      properties: { title: { type: "string", description: "Name of the new list" } },
      required: ["title"],
    },
    run: async (env, a) => {
      const l = await gapi(env, "POST", "/users/@me/lists", { title: a.title });
      return { id: l.id, title: l.title };
    },
  },
  {
    name: "rename_tasklist",
    description: "Rename an existing task list.",
    inputSchema: {
      type: "object",
      properties: { tasklist_id: { type: "string" }, title: { type: "string" } },
      required: ["tasklist_id", "title"],
    },
    run: async (env, a) => {
      const l = await gapi(env, "PATCH", `/users/@me/lists/${encodeURIComponent(a.tasklist_id)}`, { title: a.title });
      return { id: l.id, title: l.title };
    },
  },
  {
    name: "delete_tasklist",
    description: "Permanently delete a task list and all its tasks. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: { tasklist_id: { type: "string" } },
      required: ["tasklist_id"],
    },
    annotations: { destructiveHint: true },
    run: async (env, a) => {
      await gapi(env, "DELETE", `/users/@me/lists/${encodeURIComponent(a.tasklist_id)}`);
      return { deleted: a.tasklist_id };
    },
  },
  {
    name: "list_tasks",
    description: "List the tasks in a task list in the order Google Tasks shows them, with each task's subtasks nested under it.",
    inputSchema: {
      type: "object",
      properties: {
        tasklist_id: { type: "string", description: "List id from list_tasklists. Use '@default' for the default list." },
        show_completed: { type: "boolean", description: "Include completed tasks (default false)" },
      },
      required: ["tasklist_id"],
    },
    annotations: { readOnlyHint: true },
    run: async (env, a) => {
      const out = [];
      let pageToken;
      do {
        const q = new URLSearchParams({
          maxResults: "100",
          showCompleted: String(!!a.show_completed),
          showHidden: String(!!a.show_completed),
          ...(pageToken ? { pageToken } : {}),
        });
        const d = await gapi(env, "GET", `/lists/${enc(a.tasklist_id)}/tasks?${q}`);
        out.push(...(d.items || []));
        pageToken = d.nextPageToken;
      } while (pageToken);
      return nestTasks(out);
    },
  },
  {
    name: "add_tasks",
    description:
      "Add tasks to a list, in the order given. They go at the top of the list unless you give previous. " +
      "Give parent to add them as subtasks of an existing task, or give an item its own subtasks to create both at once. " +
      `Google Tasks allows one level of subtasks. Up to ${MAX_WRITES} tasks (subtasks included) per call.`,
    inputSchema: {
      type: "object",
      properties: {
        tasklist_id: { type: "string" },
        tasks: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              ...TASK_FIELDS,
              subtasks: {
                type: "array",
                description: "Subtasks to create under this task, in order",
                items: { type: "object", properties: TASK_FIELDS, required: ["title"] },
              },
            },
            required: ["title"],
          },
        },
        parent: { type: "string", description: "Task id: add the tasks as its subtasks" },
        previous: { type: "string", description: "Id of a sibling task: place the new tasks right after it. Omit to put them first." },
      },
      required: ["tasklist_id", "tasks"],
    },
    run: async (env, a) => {
      const total = a.tasks.reduce((n, t) => n + 1 + (t.subtasks?.length || 0), 0);
      for (const t of a.tasks) [t, ...(t.subtasks || [])].forEach(checkLength);
      if (total > MAX_WRITES) throw new Error(`That's ${total} tasks; add at most ${MAX_WRITES} per call.`);
      if (a.parent && a.tasks.some((t) => t.subtasks?.length)) throw new Error("Google Tasks allows only one level of subtasks.");
      const insert = (t, parent, previous) =>
        gapi(env, "POST", `/lists/${enc(a.tasklist_id)}/tasks${qs({ parent, previous })}`, { title: t.title, notes: t.notes, due: normDue(t.due) });

      // Each task goes right after the one before it, which keeps the given order.
      const created = [];
      try {
        let previous = a.previous;
        for (const t of a.tasks) {
          const r = await insert(t, a.parent, previous);
          previous = r.id;
          const item = { id: r.id, title: r.title };
          created.push(item);
          let previousSub;
          for (const s of t.subtasks || []) {
            const c = await insert(s, r.id, previousSub);
            previousSub = c.id;
            (item.subtasks ||= []).push({ id: c.id, title: c.title });
          }
        }
      } catch (e) {
        if (created.length) throw new Error(`${e.message}\nCreated before the error: ${JSON.stringify(created)}`);
        throw e;
      }
      return created;
    },
  },
  {
    name: "get_task",
    description:
      "Get one task or subtask with all of its details (notes), due date, status, parent and any links Google attached " +
      "(for example the email or document it was created from).",
    inputSchema: {
      type: "object",
      properties: { tasklist_id: { type: "string" }, task_id: { type: "string" } },
      required: ["tasklist_id", "task_id"],
    },
    annotations: { readOnlyHint: true },
    run: async (env, a) => taskDetails(await gapi(env, "GET", `/lists/${enc(a.tasklist_id)}/tasks/${enc(a.task_id)}`)),
  },
  {
    name: "update_task",
    description:
      "Change one task or subtask: its title, details (notes) or due date, or mark it completed / not completed. " +
      "notes replaces the existing details; append_notes adds text after them and keeps what's there. Fields you omit are left unchanged.",
    inputSchema: {
      type: "object",
      properties: {
        tasklist_id: { type: "string" },
        task_id: { type: "string" },
        title: { type: "string" },
        notes: { type: "string", description: `${NOTES_DESCRIPTION}. Replaces the existing details; "" clears them.` },
        append_notes: {
          type: "string",
          description: "Text to add to the end of the existing details, on a new line. Use this to add details without losing the current ones.",
        },
        due: { type: "string", description: "YYYY-MM-DD, or empty string to clear" },
        completed: { type: "boolean" },
      },
      required: ["tasklist_id", "task_id"],
    },
    run: async (env, a) => {
      if (a.notes !== undefined && a.append_notes !== undefined) throw new Error("Give notes or append_notes, not both.");
      const path = `/lists/${enc(a.tasklist_id)}/tasks/${enc(a.task_id)}`;
      const patch = {};
      if (a.title !== undefined) patch.title = a.title;
      if (a.notes !== undefined) patch.notes = a.notes;
      if (a.append_notes) {
        const { notes } = await gapi(env, "GET", path);
        patch.notes = notes ? `${notes.replace(/\s+$/, "")}\n${a.append_notes}` : a.append_notes;
      }
      checkLength(patch);
      if (a.due !== undefined) patch.due = a.due === "" ? null : normDue(a.due);
      if (a.completed !== undefined) {
        patch.status = a.completed ? "completed" : "needsAction";
        if (!a.completed) patch.completed = null;
      }
      if (!Object.keys(patch).length) throw new Error("Nothing to change: give title, notes, append_notes, due or completed.");
      const t = await gapi(env, "PATCH", path, patch);
      return { id: t.id, title: t.title, status: t.status, due: t.due?.slice(0, 10), notes: t.notes };
    },
  },
  {
    name: "move_task",
    description:
      "Move a task: change its position, make it a subtask of another task (or a top-level task again), or move it to another list. " +
      "Its subtasks move with it. It goes right after previous, or first among its new siblings if previous is omitted.",
    inputSchema: {
      type: "object",
      properties: {
        tasklist_id: { type: "string", description: "The list the task is in now" },
        task_id: { type: "string" },
        parent: {
          type: "string",
          description: 'Task id to nest it under, or "" to make it a top-level task. Omit to keep its current parent (within the same list).',
        },
        previous: { type: "string", description: "Id of the sibling it should come right after. Omit to put it first." },
        destination_tasklist_id: {
          type: "string",
          description: "Move it to this list. parent and previous then refer to tasks in that list; it becomes top-level unless parent is given.",
        },
      },
      required: ["tasklist_id", "task_id"],
    },
    run: async (env, a) => {
      const from = `/lists/${enc(a.tasklist_id)}/tasks/${enc(a.task_id)}`;
      const toList = a.destination_tasklist_id && a.destination_tasklist_id !== a.tasklist_id ? a.destination_tasklist_id : undefined;
      // Google's move makes a task top-level unless a parent is given, so look up the current parent to keep it.
      const parent = a.parent ?? (toList ? undefined : (await gapi(env, "GET", from)).parent);
      const t = await gapi(env, "POST", `${from}/move${qs({ parent, previous: a.previous, destinationTasklist: toList })}`);
      return { id: t.id, title: t.title, tasklist_id: toList ?? a.tasklist_id, parent: t.parent ?? null };
    },
  },
  {
    name: "reorder_tasks",
    description:
      "Put sibling tasks (top-level tasks, or subtasks of the same parent) in a new order. List their ids in the order you want: " +
      "they're placed one after another at the top, or right after the task given as after. Siblings you leave out keep their relative order. " +
      `Up to ${MAX_WRITES} tasks per call.`,
    inputSchema: {
      type: "object",
      properties: {
        tasklist_id: { type: "string" },
        task_ids: { type: "array", minItems: 1, items: { type: "string" }, description: "Task ids in the new order" },
        after: { type: "string", description: "Id of a sibling to place them after. Omit to start at the top." },
      },
      required: ["tasklist_id", "task_ids"],
    },
    run: async (env, a) => {
      if (a.task_ids.length > MAX_WRITES) throw new Error(`Reorder at most ${MAX_WRITES} tasks per call.`);
      const list = `/lists/${enc(a.tasklist_id)}/tasks`;
      const { parent } = await gapi(env, "GET", `${list}/${enc(a.task_ids[0])}`);
      let previous = a.after;
      for (const id of a.task_ids) {
        await gapi(env, "POST", `${list}/${enc(id)}/move${qs({ parent, previous })}`);
        previous = id;
      }
      return { reordered: a.task_ids.length, parent: parent ?? null };
    },
  },
  {
    name: "delete_task",
    description: "Delete a task.",
    inputSchema: {
      type: "object",
      properties: { tasklist_id: { type: "string" }, task_id: { type: "string" } },
      required: ["tasklist_id", "task_id"],
    },
    annotations: { destructiveHint: true },
    run: async (env, a) => {
      await gapi(env, "DELETE", `/lists/${encodeURIComponent(a.tasklist_id)}/tasks/${encodeURIComponent(a.task_id)}`);
      return { deleted: a.task_id };
    },
  },
  {
    name: "clear_completed",
    description: "Hide all completed tasks from a list (Google's 'Delete all completed').",
    inputSchema: {
      type: "object",
      properties: { tasklist_id: { type: "string" } },
      required: ["tasklist_id"],
    },
    run: async (env, a) => {
      await gapi(env, "POST", `/lists/${encodeURIComponent(a.tasklist_id)}/clear`);
      return { cleared: a.tasklist_id };
    },
  },
];

const toolMap = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

async function handleRpc(msg, env) {
  const { id, method, params } = msg;
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  const err = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

  switch (method) {
    case "initialize": {
      const v = SUPPORTED_VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : SUPPORTED_VERSIONS[0];
      return ok({
        protocolVersion: v,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "google-tasks", version: "1.2.0" },
        instructions:
          "Manage the user's Google Tasks. Call list_tasklists first to find list ids, then list_tasks to see a list's tasks " +
          "in order with their subtasks. Google Tasks allows one level of subtasks. A task's \"Details\" in the Google Tasks app " +
          "are its notes: set them with add_tasks or update_task (append_notes adds to them), and read one task's with get_task.",
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS.map(({ run, ...t }) => t) });
    case "tools/call": {
      const tool = toolMap[params?.name];
      if (!tool) return err(-32602, `Unknown tool: ${params?.name}`);
      try {
        const result = await tool.run(env, params.arguments || {});
        return ok({ content: [{ type: "text", text: JSON.stringify(result, null, 2) }] });
      } catch (e) {
        return ok({ content: [{ type: "text", text: String(e.message || e) }], isError: true });
      }
    }
    default:
      if (id === undefined) return null; // notification
      return err(-32601, `Method not found: ${method}`);
  }
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");

    const m = url.pathname.match(/^\/mcp\/([^/]+)\/?$/);
    if (!m || !env.URL_SECRET || !safeEqual(m[1], env.URL_SECRET)) return new Response("Not found", { status: 404 });

    if (request.method === "GET" || request.method === "DELETE") {
      return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
    }
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

    let body;
    try {
      body = await request.json();
    } catch {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
    }

    const batch = Array.isArray(body);
    const replies = (await Promise.all((batch ? body : [body]).map((msg) => handleRpc(msg, env)))).filter(Boolean);
    if (replies.length === 0) return new Response(null, { status: 202 });
    return Response.json(batch ? replies : replies[0]);
  },
};
