const app = document.querySelector("#app");

const state = {
  token: localStorage.getItem("ttm_token"),
  user: JSON.parse(localStorage.getItem("ttm_user") || "null"),
  view: "dashboard",
  data: { dashboard: null, projects: [], tasks: [], users: [] }
};

const statusLabels = { TODO: "To do", IN_PROGRESS: "In progress", DONE: "Done" };

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
      ...(options.headers || {})
    }
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data;
}

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function setSession({ token, user }) {
  state.token = token;
  state.user = user;
  localStorage.setItem("ttm_token", token);
  localStorage.setItem("ttm_user", JSON.stringify(user));
}

function clearSession() {
  localStorage.removeItem("ttm_token");
  localStorage.removeItem("ttm_user");
  state.token = null;
  state.user = null;
}

function message(text, type = "error") {
  const el = document.querySelector(".message");
  if (!el) return;
  el.textContent = text;
  el.className = `message show ${type}`;
  setTimeout(() => el.classList.remove("show"), 3200);
}

function renderAuth(mode = "login") {
  app.innerHTML = `
    <main class="auth-page">
      <section class="auth-shell">
        <div class="auth-panel">
          <h1>Team Task Manager</h1>
          <p>Create projects, assign work, track overdue tasks, and keep Admin/Member access clean from one live app.</p>
        </div>
        <div class="auth-card">
          <h2>${mode === "login" ? "Log in" : "Create account"}</h2>
          <div class="message"></div>
          <form class="form" id="authForm">
            ${mode === "signup" ? `<label>Name<input name="name" autocomplete="name" required /></label>` : ""}
            <label>Email<input name="email" type="email" autocomplete="email" required /></label>
            <label>Password<input name="password" type="password" autocomplete="${mode === "login" ? "current-password" : "new-password"}" required minlength="6" /></label>
            <button>${mode === "login" ? "Log in" : "Sign up"}</button>
          </form>
          <button class="ghost" id="switchAuth">${mode === "login" ? "Need an account? Sign up" : "Have an account? Log in"}</button>
        </div>
      </section>
    </main>
  `;
  document.querySelector("#switchAuth").addEventListener("click", () => renderAuth(mode === "login" ? "signup" : "login"));
  document.querySelector("#authForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const result = await api(`/api/auth/${mode}`, { method: "POST", body: JSON.stringify(body) });
      setSession(result);
      await loadApp();
    } catch (error) {
      message(error.message);
    }
  });
}

async function loadData() {
  const [dashboard, projects, tasks, users] = await Promise.all([
    api("/api/dashboard"),
    api("/api/projects"),
    api("/api/tasks"),
    api("/api/users")
  ]);
  state.data = { dashboard, projects, tasks, users };
}

async function loadApp() {
  try {
    await loadData();
    renderApp();
  } catch (error) {
    clearSession();
    renderAuth();
  }
}

function renderApp() {
  app.innerHTML = `
    <header class="topbar">
      <div class="brand"><span class="mark">TT</span><span>Team Task Manager</span></div>
      <div class="userbar">
        <span>${escapeHtml(state.user.name)}</span>
        <span class="role">${state.user.role}</span>
        <button class="secondary" id="logout">Log out</button>
      </div>
    </header>
    <main class="layout">
      <nav class="sidebar">
        ${navButton("dashboard", "Dashboard")}
        ${navButton("projects", "Projects")}
        ${navButton("tasks", "Tasks")}
      </nav>
      <section class="content" id="content"></section>
    </main>
    <div class="overlay" id="modal"></div>
  `;
  document.querySelector("#logout").addEventListener("click", () => {
    clearSession();
    renderAuth();
  });
  document.querySelectorAll("[data-view]").forEach((button) => {
    button.addEventListener("click", () => {
      state.view = button.dataset.view;
      renderApp();
    });
  });
  renderContent();
}

function navButton(view, label) {
  return `<button class="nav-item ${state.view === view ? "active" : ""}" data-view="${view}">${label}</button>`;
}

function renderContent() {
  const content = document.querySelector("#content");
  if (state.view === "dashboard") content.innerHTML = dashboardHtml();
  if (state.view === "projects") content.innerHTML = projectsHtml();
  if (state.view === "tasks") content.innerHTML = tasksHtml();
  wireActions();
}

function dashboardHtml() {
  const d = state.data.dashboard;
  return `
    <section class="grid stats">
      ${stat("Projects", d.totals.projects)}
      ${stat("Tasks", d.totals.tasks)}
      ${stat("Assigned to me", d.totals.assignedToMe)}
      ${stat("Overdue", d.totals.overdue)}
    </section>
    <section class="panel">
      <div class="panel-head"><h2>Status overview</h2></div>
      <div class="grid cards">
        ${Object.entries(d.byStatus).map(([status, count]) => `
          <article class="card"><span class="pill ${status}">${statusLabels[status]}</span><strong>${count} tasks</strong></article>
        `).join("")}
      </div>
    </section>
    <section class="panel">
      <div class="panel-head"><h2>Due soon and overdue</h2></div>
      ${taskRows([...d.overdue, ...d.upcoming])}
    </section>
  `;
}

function stat(label, value) {
  return `<article class="stat"><span class="muted">${label}</span><strong>${value}</strong></article>`;
}

function projectsHtml() {
  return `
    <section class="panel">
      <div class="panel-head">
        <h2>Projects</h2>
        <button id="newProject" ${state.user.role !== "ADMIN" ? "disabled" : ""}>New project</button>
      </div>
      <div class="grid cards">
        ${state.data.projects.map((project) => `
          <article class="card">
            <h3>${escapeHtml(project.name)}</h3>
            <p class="muted">${escapeHtml(project.description || "No description yet.")}</p>
            <div class="meta">
              <span>${project.member_count} members</span>
              <span>${project.task_count} tasks</span>
              <span>${project.done_count || 0} done</span>
            </div>
            <button class="secondary" data-project="${project.id}">Manage</button>
          </article>
        `).join("") || `<p class="muted">No projects yet.</p>`}
      </div>
    </section>
  `;
}

function tasksHtml() {
  return `
    <section class="panel">
      <div class="panel-head">
        <h2>Tasks</h2>
        <button id="newTask">New task</button>
      </div>
      ${taskRows(state.data.tasks, true)}
    </section>
  `;
}

function taskRows(tasks, editable = false) {
  if (!tasks.length) return `<p class="muted">No tasks to show.</p>`;
  return tasks.map((task) => `
    <div class="task-row">
      <div class="task-title">
        <strong>${escapeHtml(task.title)}</strong>
        <span class="muted">${escapeHtml(task.project_name || "")}</span>
      </div>
      <span class="pill ${task.status}">${statusLabels[task.status]}</span>
      <span class="pill ${task.priority}">${task.priority}</span>
      <span class="muted">${escapeHtml(task.assignee_name || "Unassigned")}</span>
      ${editable ? `<select data-status="${task.id}">
        ${Object.keys(statusLabels).map((status) => `<option value="${status}" ${task.status === status ? "selected" : ""}>${statusLabels[status]}</option>`).join("")}
      </select>` : `<span class="muted">${task.due_date || "No due date"}</span>`}
    </div>
  `).join("");
}

function wireActions() {
  document.querySelector("#newProject")?.addEventListener("click", () => openProjectModal());
  document.querySelector("#newTask")?.addEventListener("click", () => openTaskModal());
  document.querySelectorAll("[data-status]").forEach((select) => {
    select.addEventListener("change", async () => {
      await api(`/api/tasks/${select.dataset.status}`, { method: "PATCH", body: JSON.stringify({ status: select.value }) });
      await loadData();
      renderApp();
    });
  });
  document.querySelectorAll("[data-project]").forEach((button) => {
    button.addEventListener("click", async () => openProjectDetails(button.dataset.project));
  });
}

function openModal(html) {
  const modal = document.querySelector("#modal");
  modal.innerHTML = `<div class="modal">${html}</div>`;
  modal.classList.add("show");
  modal.querySelector("[data-close]")?.addEventListener("click", closeModal);
}

function closeModal() {
  document.querySelector("#modal").classList.remove("show");
}

function projectOptions() {
  return state.data.projects.map((project) => `<option value="${project.id}">${escapeHtml(project.name)}</option>`).join("");
}

function userOptions(blank = true) {
  return `${blank ? `<option value="">Unassigned</option>` : ""}${state.data.users.map((user) => `<option value="${user.id}">${escapeHtml(user.name)} (${user.role})</option>`).join("")}`;
}

function openProjectModal() {
  openModal(`
    <div class="modal-head"><h2>New project</h2><button class="secondary" data-close>Close</button></div>
    <div class="message"></div>
    <form class="form" id="projectForm">
      <label>Name<input name="name" required /></label>
      <label>Description<textarea name="description"></textarea></label>
      <button>Create project</button>
    </form>
  `);
  document.querySelector("#projectForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await api("/api/projects", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))) });
      closeModal();
      await loadData();
      renderApp();
    } catch (error) {
      message(error.message);
    }
  });
}

function openTaskModal() {
  openModal(`
    <div class="modal-head"><h2>New task</h2><button class="secondary" data-close>Close</button></div>
    <div class="message"></div>
    <form class="form" id="taskForm">
      <label>Project<select name="project_id" required>${projectOptions()}</select></label>
      <label>Title<input name="title" required /></label>
      <label>Description<textarea name="description"></textarea></label>
      <div class="two">
        <label>Assignee<select name="assignee_id">${userOptions()}</select></label>
        <label>Due date<input name="due_date" type="date" /></label>
      </div>
      <div class="two">
        <label>Status<select name="status"><option value="TODO">To do</option><option value="IN_PROGRESS">In progress</option><option value="DONE">Done</option></select></label>
        <label>Priority<select name="priority"><option>LOW</option><option selected>MEDIUM</option><option>HIGH</option></select></label>
      </div>
      <button>Create task</button>
    </form>
  `);
  document.querySelector("#taskForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await api("/api/tasks", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))) });
      closeModal();
      await loadData();
      renderApp();
    } catch (error) {
      message(error.message);
    }
  });
}

async function openProjectDetails(id) {
  const project = await api(`/api/projects/${id}`);
  openModal(`
    <div class="modal-head"><h2>${escapeHtml(project.name)}</h2><button class="secondary" data-close>Close</button></div>
    <p class="muted">${escapeHtml(project.description || "No description yet.")}</p>
    <h3>Members</h3>
    <div class="grid">
      ${project.members.map((member) => `<div class="meta"><strong>${escapeHtml(member.name)}</strong><span>${escapeHtml(member.email)}</span><span class="role">${member.role}</span></div>`).join("")}
    </div>
    <form class="inline" id="memberForm">
      <label>User<select name="user_id">${userOptions(false)}</select></label>
      <label>Role<select name="role"><option>MEMBER</option><option>ADMIN</option></select></label>
      <span></span>
      <button>Add</button>
    </form>
  `);
  document.querySelector("#memberForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    await api(`/api/projects/${id}/members`, { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))) });
    closeModal();
    await loadData();
    renderApp();
  });
}

if (state.token) {
  loadApp();
} else {
  renderAuth();
}
