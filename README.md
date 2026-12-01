# Pocketwise - Student Expense Tracker (with backend)

A Web Technology mini project. The frontend is plain HTML/CSS/JavaScript; the backend is
**Node.js + SQLite** with user accounts (register / login), so data is stored on the server
instead of in the browser's localStorage.

## How to run

1. Install **Node.js 22.13 or newer** (download the LTS version from https://nodejs.org).
   Check with `node -v`.
2. Open a terminal in this folder and run:
   ```
   npm start
   ```
3. Open **http://localhost:3000**, click **Create an account**, and start adding entries.

There is nothing to `npm install`: the server uses only what comes built into Node.js
(`http`, `crypto`, `node:sqlite`).

To check that everything works, run `npm test` (30 automatic checks).

## Project structure

```
pocketwise/
├── server.js        the web server + all API routes + validation
├── db.js            opens the SQLite database and creates the tables
├── auth.js          password hashing (scrypt) and login tokens (JWT)
├── test.js          automatic API tests (npm test)
├── package.json
├── public/
│   └── index.html   the website (HTML + CSS + JS)
└── data/            created on first run: pocketwise.db and secret.key (not for Git)
```

## How it works

```
Browser (public/index.html)  --fetch()-->  server.js  --SQL-->  data/pocketwise.db
        ^                                      |
        '------------- JSON response ----------'
```

1. **Register / Login:** the server stores only a salted *hash* of the password, never the
   password itself. On success it returns a signed **token** (JWT, valid 7 days).
2. The browser keeps the token and sends it as `Authorization: Bearer <token>` with every request.
3. The server checks the token, finds out which user is calling, and only reads or changes
   **that user's** rows (`WHERE user_id = ?`).
4. The server **validates** every input again (amount > 0, valid category, valid date...),
   because the browser's checks can be bypassed.
5. All SQL uses `?` placeholders (prepared statements), which prevents SQL injection.

## API reference

| Method | URL | Login needed | What it does |
|---|---|---|---|
| POST | `/api/register` | no | create account `{email, password}` -> `{token, email}` |
| POST | `/api/login` | no | sign in `{email, password}` -> `{token, email}` |
| GET | `/api/me` | yes | current user's email |
| GET | `/api/transactions` | yes | list my transactions |
| POST | `/api/transactions` | yes | add `{type, description, amount, category, date}` |
| PUT | `/api/transactions/:id` | yes | edit one |
| DELETE | `/api/transactions/:id` | yes | delete one |
| DELETE | `/api/transactions` | yes | delete all of mine ("Clear all data") |
| GET | `/api/budget` | yes | my monthly budget `{amount}` |
| PUT | `/api/budget` | yes | set budget `{amount}` |
| GET | `/api/health` | no | `{ok: true}` |

Status codes used: `200` OK, `201` created, `204` done (no content), `400` invalid input,
`401` not signed in, `404` not found, `409` email already registered.

## Database tables

- **users**: `id, email (unique), password_hash, created_at`
- **transactions**: `id, user_id, type, description, amount, category, date, created_at`
- **budgets**: `user_id, amount`

## Settings (optional)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | port the server listens on |
| `JWT_SECRET` | auto-generated in `data/secret.key` | key used to sign login tokens |
| `DB_FILE` | `data/pocketwise.db` | database file location |

## Troubleshooting

- **`node:sqlite` not found / unknown flag** -> your Node.js is too old. Install the latest LTS.
- **Port already in use** -> run with another port: `PORT=4000 npm start` (Windows PowerShell:
  `$env:PORT=4000; npm start`).
- **"Cannot reach the server"** on the page -> the server is not running; run `npm start`.
- **Open the site through `http://localhost:3000`**, not by double-clicking `index.html`;
  otherwise the API calls have no server to talk to.
- **Forgot all passwords / want a fresh start** -> stop the server and delete the `data` folder.

## Ideas to extend it

CSV export, a monthly summary route, edit profile / change password, login rate limiting,
deploying to Render or Railway.
