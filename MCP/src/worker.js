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
    description: "List the tasks in a task list, in their displayed order.",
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
        const d = await gapi(env, "GET", `/lists/${encodeURIComponent(a.tasklist_id)}/tasks?${q}`);
        for (const t of d.items || [])
          out.push({ id: t.id, title: t.title, notes: t.notes, due: t.due, status: t.status, position: t.position, parent: t.parent });
        pageToken = d.nextPageToken;
      } while (pageToken);
      out.sort((x, y) => (x.position < y.position ? -1 : 1));
      return out;
    },
  },
  {
    name: "add_tasks",
    description: "Add one or more tasks to a list. They appear at the top of the list in the order given.",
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
              title: { type: "string" },
              notes: { type: "string" },
              due: { type: "string", description: "Due date, YYYY-MM-DD" },
            },
            required: ["title"],
          },
        },
      },
      required: ["tasklist_id", "tasks"],
    },
    run: async (env, a) => {
      // New tasks go to the top, so insert in reverse to keep the given order.
      const created = [];
      for (const t of [...a.tasks].reverse()) {
        const r = await gapi(env, "POST", `/lists/${encodeURIComponent(a.tasklist_id)}/tasks`, {
          title: t.title,
          notes: t.notes,
          due: normDue(t.due),
        });
        created.unshift({ id: r.id, title: r.title });
      }
      return created;
    },
  },
  {
    name: "update_task",
    description: "Change a task's title, notes or due date, or mark it completed / not completed.",
    inputSchema: {
      type: "object",
      properties: {
        tasklist_id: { type: "string" },
        task_id: { type: "string" },
        title: { type: "string" },
        notes: { type: "string" },
        due: { type: "string", description: "YYYY-MM-DD, or empty string to clear" },
        completed: { type: "boolean" },
      },
      required: ["tasklist_id", "task_id"],
    },
    run: async (env, a) => {
      const patch = {};
      if (a.title !== undefined) patch.title = a.title;
      if (a.notes !== undefined) patch.notes = a.notes;
      if (a.due !== undefined) patch.due = a.due === "" ? null : normDue(a.due);
      if (a.completed !== undefined) {
        patch.status = a.completed ? "completed" : "needsAction";
        if (!a.completed) patch.completed = null;
      }
      const t = await gapi(env, "PATCH", `/lists/${encodeURIComponent(a.tasklist_id)}/tasks/${encodeURIComponent(a.task_id)}`, patch);
      return { id: t.id, title: t.title, status: t.status, due: t.due, notes: t.notes };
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
        serverInfo: { name: "google-tasks", version: "1.0.0" },
        instructions: "Manage the user's Google Tasks. Call list_tasklists first to find list ids.",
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
