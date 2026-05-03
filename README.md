# Team Task Manager

A full-stack Team Task Manager for the assignment brief. Users can sign up, log in, create projects, manage team members, assign tasks, update task status, and monitor progress from a dashboard.

## Features

- Authentication with signed tokens and hashed passwords
- Admin/Member role-based access control
- Project creation and project team management
- Task creation, assignment, priority, due date, and status tracking
- Dashboard totals for projects, tasks, assigned work, overdue work, and status counts
- REST API backed by SQLite relational tables
- Single deployable Node app for Railway

## Tech Stack

- Node.js HTTP server
- Built-in `node:sqlite` database
- Vanilla HTML/CSS/JavaScript frontend
- No external runtime dependencies

## Run Locally

```bash
npm install
npm run seed
npm start
```

Open `http://localhost:3000`.

Demo accounts after seeding:

- Admin: `admin@example.com` / `password123`
- Member: `member@example.com` / `password123`

The first real user who signs up in an empty database becomes an `ADMIN`. Later signups become `MEMBER`.

## Environment Variables

```bash
PORT=3000
DATABASE_FILE=./team_task_manager.sqlite
JWT_SECRET=replace-with-a-long-random-secret
```

## Railway Deployment

1. Push this repository to GitHub.
2. Create a new Railway project from the GitHub repo.
3. Add environment variables:
   - `JWT_SECRET`: a long random production secret
   - `DATABASE_FILE`: `/data/team_task_manager.sqlite` if using a Railway volume, or leave unset for the app directory
4. Add a Railway volume mounted at `/data` if you want SQLite data to persist across redeploys.
5. Railway will run `npm start` from `railway.json`.
6. Open the Railway generated domain and create the first account. That first account is the Admin.

## REST API

Auth:

- `POST /api/auth/signup`
- `POST /api/auth/login`
- `GET /api/me`

Projects:

- `GET /api/projects`
- `POST /api/projects` Admin only
- `GET /api/projects/:id`
- `POST /api/projects/:id/members` Project admin/Admin only

Tasks:

- `GET /api/tasks`
- `POST /api/tasks` Project admin/Admin only
- `PATCH /api/tasks/:id` Project admin can edit fields; assignees can update status

Dashboard:

- `GET /api/dashboard`
- `GET /api/health`

## Submission Checklist

- Live URL: deploy on Railway and paste the generated URL
- GitHub repo: push this folder to GitHub
- README: included
- Demo video: record 2-5 minutes covering signup/login, project creation, adding a member, creating a task, changing status, and dashboard updates
