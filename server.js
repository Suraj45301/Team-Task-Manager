const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.PORT || 3000);
const DATABASE_FILE = process.env.DATABASE_FILE || path.join(__dirname, "team_task_manager.sqlite");
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-before-deploying";
const PUBLIC_DIR = path.join(__dirname, "public");

const db = new DatabaseSync(DATABASE_FILE);
db.exec("PRAGMA foreign_keys = ON;");
db.exec("PRAGMA journal_mode = WAL;");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('ADMIN', 'MEMBER')) DEFAULT 'MEMBER',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    owner_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS project_members (
    project_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('ADMIN', 'MEMBER')) DEFAULT 'MEMBER',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (project_id, user_id),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('TODO', 'IN_PROGRESS', 'DONE')) DEFAULT 'TODO',
    priority TEXT NOT NULL CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH')) DEFAULT 'MEDIUM',
    assignee_id INTEGER,
    due_date TEXT,
    created_by INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (assignee_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
  );
`);

const statements = {
  userByEmail: db.prepare("SELECT * FROM users WHERE lower(email) = lower(?)"),
  userById: db.prepare("SELECT id, name, email, role, created_at FROM users WHERE id = ?"),
  projectById: db.prepare("SELECT * FROM projects WHERE id = ?"),
  membership: db.prepare("SELECT * FROM project_members WHERE project_id = ? AND user_id = ?"),
  taskById: db.prepare("SELECT * FROM tasks WHERE id = ?")
};

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(":");
  const candidate = hashPassword(password, salt).split(":")[1];
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(candidate, "hex"));
}

function base64Url(input) {
  return Buffer.from(input).toString("base64url");
}

function signToken(user) {
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64Url(JSON.stringify({
    sub: user.id,
    role: user.role,
    name: user.name,
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7
  }));
  const signature = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

function verifyToken(token) {
  if (!token) return null;
  const [header, payload, signature] = token.split(".");
  if (!header || !payload || !signature) return null;
  const expected = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${payload}`).digest("base64url");
  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  if (data.exp < Math.floor(Date.now() / 1000)) return null;
  return statements.userById.get(data.sub) || null;
}

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

function badRequest(message, fields = {}) {
  const error = new Error(message);
  error.status = 400;
  error.fields = fields;
  return error;
}

function requireFields(body, required) {
  const fields = {};
  for (const key of required) {
    if (typeof body[key] !== "string" || body[key].trim() === "") fields[key] = "Required";
  }
  if (Object.keys(fields).length) throw badRequest("Validation failed", fields);
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw badRequest("Invalid JSON body");
  }
}

function cleanUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role, created_at: user.created_at };
}

function getUser(req) {
  const auth = req.headers.authorization || "";
  return verifyToken(auth.startsWith("Bearer ") ? auth.slice(7) : "");
}

function requireAuth(req) {
  const user = getUser(req);
  if (!user) {
    const error = new Error("Authentication required");
    error.status = 401;
    throw error;
  }
  return user;
}

function canManageProject(projectId, user) {
  if (user.role === "ADMIN") return true;
  const member = statements.membership.get(projectId, user.id);
  return member?.role === "ADMIN";
}

function canViewProject(projectId, user) {
  if (user.role === "ADMIN") return true;
  return Boolean(statements.membership.get(projectId, user.id));
}

function assertProjectAccess(projectId, user, manage = false) {
  const project = statements.projectById.get(projectId);
  if (!project) {
    const error = new Error("Project not found");
    error.status = 404;
    throw error;
  }
  const allowed = manage ? canManageProject(projectId, user) : canViewProject(projectId, user);
  if (!allowed) {
    const error = new Error("You do not have access to this project");
    error.status = 403;
    throw error;
  }
  return project;
}

function listProjects(user) {
  const where = user.role === "ADMIN"
    ? ""
    : "WHERE EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?)";
  const params = user.role === "ADMIN" ? [] : [user.id];
  return db.prepare(`
    SELECT p.*, u.name AS owner_name,
      COUNT(DISTINCT pm.user_id) AS member_count,
      COUNT(DISTINCT t.id) AS task_count,
      SUM(CASE WHEN t.status = 'DONE' THEN 1 ELSE 0 END) AS done_count
    FROM projects p
    JOIN users u ON u.id = p.owner_id
    LEFT JOIN project_members pm ON pm.project_id = p.id
    LEFT JOIN tasks t ON t.project_id = p.id
    ${where}
    GROUP BY p.id
    ORDER BY p.created_at DESC
  `).all(...params);
}

function listTasks(user, filters = {}) {
  const params = [];
  const clauses = [];
  if (user.role !== "ADMIN") {
    clauses.push("EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = t.project_id AND pm.user_id = ?)");
    params.push(user.id);
  }
  if (filters.project_id) {
    clauses.push("t.project_id = ?");
    params.push(filters.project_id);
  }
  if (filters.assignedToMe) {
    clauses.push("t.assignee_id = ?");
    params.push(user.id);
  }
  if (filters.status) {
    clauses.push("t.status = ?");
    params.push(filters.status);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return db.prepare(`
    SELECT t.*, p.name AS project_name, a.name AS assignee_name, c.name AS creator_name
    FROM tasks t
    JOIN projects p ON p.id = t.project_id
    LEFT JOIN users a ON a.id = t.assignee_id
    JOIN users c ON c.id = t.created_by
    ${where}
    ORDER BY CASE t.priority WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END, COALESCE(t.due_date, '9999-12-31'), t.created_at DESC
  `).all(...params);
}

function dashboard(user) {
  const tasks = listTasks(user);
  const today = new Date().toISOString().slice(0, 10);
  const byStatus = { TODO: 0, IN_PROGRESS: 0, DONE: 0 };
  for (const task of tasks) byStatus[task.status] += 1;
  return {
    totals: {
      projects: listProjects(user).length,
      tasks: tasks.length,
      overdue: tasks.filter((task) => task.status !== "DONE" && task.due_date && task.due_date < today).length,
      assignedToMe: tasks.filter((task) => task.assignee_id === user.id && task.status !== "DONE").length
    },
    byStatus,
    overdue: tasks.filter((task) => task.status !== "DONE" && task.due_date && task.due_date < today).slice(0, 6),
    upcoming: tasks.filter((task) => task.status !== "DONE" && task.due_date && task.due_date >= today).slice(0, 6)
  };
}

function route(method, pathname, pattern) {
  if (method !== pattern.method) return null;
  const match = pathname.match(pattern.regex);
  return match ? match.groups || {} : null;
}

async function api(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/health") return send(res, 200, { ok: true });

  if (req.method === "POST" && url.pathname === "/api/auth/signup") {
    const body = await readJson(req);
    requireFields(body, ["name", "email", "password"]);
    if (!/^\S+@\S+\.\S+$/.test(body.email)) throw badRequest("Validation failed", { email: "Enter a valid email" });
    if (body.password.length < 6) throw badRequest("Validation failed", { password: "Use at least 6 characters" });
    const existing = statements.userByEmail.get(body.email);
    if (existing) throw badRequest("Email is already registered", { email: "Already registered" });
    const count = db.prepare("SELECT COUNT(*) AS count FROM users").get().count;
    const role = count === 0 ? "ADMIN" : "MEMBER";
    const result = db.prepare("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)")
      .run(body.name.trim(), body.email.trim().toLowerCase(), hashPassword(body.password), role);
    const user = statements.userById.get(result.lastInsertRowid);
    return send(res, 201, { user, token: signToken(user) });
  }

  if (req.method === "POST" && url.pathname === "/api/auth/login") {
    const body = await readJson(req);
    requireFields(body, ["email", "password"]);
    const user = statements.userByEmail.get(body.email);
    if (!user || !verifyPassword(body.password, user.password_hash)) {
      const error = new Error("Invalid email or password");
      error.status = 401;
      throw error;
    }
    return send(res, 200, { user: cleanUser(user), token: signToken(user) });
  }

  const user = requireAuth(req);

  if (req.method === "GET" && url.pathname === "/api/me") return send(res, 200, { user });
  if (req.method === "GET" && url.pathname === "/api/dashboard") return send(res, 200, dashboard(user));
  if (req.method === "GET" && url.pathname === "/api/users") {
    return send(res, 200, db.prepare("SELECT id, name, email, role, created_at FROM users ORDER BY name").all());
  }

  if (req.method === "GET" && url.pathname === "/api/projects") return send(res, 200, listProjects(user));

  if (req.method === "POST" && url.pathname === "/api/projects") {
    if (user.role !== "ADMIN") {
      const error = new Error("Only admins can create projects");
      error.status = 403;
      throw error;
    }
    const body = await readJson(req);
    requireFields(body, ["name"]);
    const result = db.prepare("INSERT INTO projects (name, description, owner_id) VALUES (?, ?, ?)")
      .run(body.name.trim(), String(body.description || "").trim(), user.id);
    db.prepare("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'ADMIN')").run(result.lastInsertRowid, user.id);
    return send(res, 201, statements.projectById.get(result.lastInsertRowid));
  }

  let params = route(req.method, url.pathname, { method: "GET", regex: /^\/api\/projects\/(?<id>\d+)$/ });
  if (params) {
    const project = assertProjectAccess(Number(params.id), user);
    const members = db.prepare(`
      SELECT pm.project_id, pm.user_id, pm.role, u.name, u.email
      FROM project_members pm JOIN users u ON u.id = pm.user_id
      WHERE pm.project_id = ?
      ORDER BY pm.role, u.name
    `).all(project.id);
    const tasks = listTasks(user, { project_id: project.id });
    return send(res, 200, { ...project, members, tasks });
  }

  params = route(req.method, url.pathname, { method: "POST", regex: /^\/api\/projects\/(?<id>\d+)\/members$/ });
  if (params) {
    const projectId = Number(params.id);
    assertProjectAccess(projectId, user, true);
    const body = await readJson(req);
    const userId = Number(body.user_id);
    const role = body.role === "ADMIN" ? "ADMIN" : "MEMBER";
    if (!statements.userById.get(userId)) throw badRequest("User not found", { user_id: "Choose an existing user" });
    db.prepare(`
      INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)
      ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role
    `).run(projectId, userId, role);
    return send(res, 200, { ok: true });
  }

  if (req.method === "GET" && url.pathname === "/api/tasks") {
    const filters = {
      assignedToMe: url.searchParams.get("assignedToMe") === "true",
      status: url.searchParams.get("status")
    };
    return send(res, 200, listTasks(user, filters));
  }

  if (req.method === "POST" && url.pathname === "/api/tasks") {
    const body = await readJson(req);
    requireFields(body, ["title"]);
    const projectId = Number(body.project_id);
    assertProjectAccess(projectId, user, true);
    const assigneeId = body.assignee_id ? Number(body.assignee_id) : null;
    if (assigneeId && !statements.membership.get(projectId, assigneeId)) {
      throw badRequest("Assignee must be a project member", { assignee_id: "Add this user to the project first" });
    }
    const status = ["TODO", "IN_PROGRESS", "DONE"].includes(body.status) ? body.status : "TODO";
    const priority = ["LOW", "MEDIUM", "HIGH"].includes(body.priority) ? body.priority : "MEDIUM";
    const dueDate = body.due_date || null;
    const result = db.prepare(`
      INSERT INTO tasks (project_id, title, description, status, priority, assignee_id, due_date, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(projectId, body.title.trim(), String(body.description || "").trim(), status, priority, assigneeId, dueDate, user.id);
    return send(res, 201, statements.taskById.get(result.lastInsertRowid));
  }

  params = route(req.method, url.pathname, { method: "PATCH", regex: /^\/api\/tasks\/(?<id>\d+)$/ });
  if (params) {
    const task = statements.taskById.get(Number(params.id));
    if (!task) {
      const error = new Error("Task not found");
      error.status = 404;
      throw error;
    }
    const manager = canManageProject(task.project_id, user);
    if (!manager && task.assignee_id !== user.id) {
      const error = new Error("You can only update assigned tasks");
      error.status = 403;
      throw error;
    }
    const body = await readJson(req);
    const next = {
      title: manager && typeof body.title === "string" ? body.title.trim() : task.title,
      description: manager && typeof body.description === "string" ? body.description.trim() : task.description,
      status: ["TODO", "IN_PROGRESS", "DONE"].includes(body.status) ? body.status : task.status,
      priority: manager && ["LOW", "MEDIUM", "HIGH"].includes(body.priority) ? body.priority : task.priority,
      assignee_id: manager && body.assignee_id !== undefined ? (body.assignee_id ? Number(body.assignee_id) : null) : task.assignee_id,
      due_date: manager && body.due_date !== undefined ? (body.due_date || null) : task.due_date
    };
    if (next.assignee_id && !statements.membership.get(task.project_id, next.assignee_id)) {
      throw badRequest("Assignee must be a project member", { assignee_id: "Add this user to the project first" });
    }
    db.prepare(`
      UPDATE tasks
      SET title = ?, description = ?, status = ?, priority = ?, assignee_id = ?, due_date = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(next.title, next.description, next.status, next.priority, next.assignee_id, next.due_date, task.id);
    return send(res, 200, statements.taskById.get(task.id));
  }

  const error = new Error("API route not found");
  error.status = 404;
  throw error;
}

function serveStatic(req, res, url) {
  const relative = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = path.normalize(path.join(PUBLIC_DIR, relative));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  const finalPath = fs.existsSync(filePath) ? filePath : path.join(PUBLIC_DIR, "index.html");
  const ext = path.extname(finalPath);
  const types = { ".html": "text/html", ".css": "text/css", ".js": "application/javascript", ".svg": "image/svg+xml" };
  res.writeHead(200, { "Content-Type": `${types[ext] || "application/octet-stream"}; charset=utf-8` });
  fs.createReadStream(finalPath).pipe(res);
}

function seed() {
  if (db.prepare("SELECT COUNT(*) AS count FROM users").get().count > 0) return;
  const admin = db.prepare("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'ADMIN')")
    .run("Asha Admin", "admin@example.com", hashPassword("password123")).lastInsertRowid;
  const member = db.prepare("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'MEMBER')")
    .run("Milan Member", "member@example.com", hashPassword("password123")).lastInsertRowid;
  const project = db.prepare("INSERT INTO projects (name, description, owner_id) VALUES (?, ?, ?)")
    .run("Launch Website", "Coordinate design, build, and QA for the launch.", admin).lastInsertRowid;
  db.prepare("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)").run(project, admin, "ADMIN");
  db.prepare("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)").run(project, member, "MEMBER");
  db.prepare(`
    INSERT INTO tasks (project_id, title, description, status, priority, assignee_id, due_date, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(project, "Finalize dashboard metrics", "Add overdue and status counts.", "IN_PROGRESS", "HIGH", member, new Date().toISOString().slice(0, 10), admin);
  db.prepare(`
    INSERT INTO tasks (project_id, title, description, status, priority, assignee_id, due_date, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(project, "Prepare demo script", "Record a concise walkthrough for submission.", "TODO", "MEDIUM", admin, null, admin);
}

if (process.argv.includes("--seed")) {
  seed();
  console.log("Seeded demo data: admin@example.com / password123 and member@example.com / password123");
  process.exit(0);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname.startsWith("/api/")) return await api(req, res, url);
    return serveStatic(req, res, url);
  } catch (error) {
    send(res, error.status || 500, {
      error: error.message || "Server error",
      fields: error.fields || undefined
    });
  }
});

server.listen(PORT, () => {
  console.log(`Team Task Manager running on http://localhost:${PORT}`);
});
