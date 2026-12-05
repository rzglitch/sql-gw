# SQL gateway

High-concurrency multi-tenant SQL gateway built with Node.js, Fastify, `@libsql/client`, Ed25519 JWTs (jose), and self-hosted libSQL Server (sqld).

Each application receives its own isolated SQLite database **namespace** inside `sqld` and a dedicated Ed25519 JWT scoped strictly to that namespace.

---

## Architecture

- **Control Plane (`/admin/apps`)**: Protected by `x-admin-key` (constant-time `timingSafeEqual` check). Provisions and deletes `sqld` namespaces via the Admin API (`:8081`) and issues Ed25519 JWTs containing both `ns` and `sqld`'s `p.rw.ns` permission claims.
- **Data Plane (`/api/db`)**: Verifies `Authorization: Bearer <APP_JWT>`, validates SQL statements with `sql-guard`, and routes queries to the tenant's isolated namespace using an LRU-cached `@libsql/client` backed by a shared `undici.Pool` with HTTP Keep-Alive and `Host: <namespace>.sqld.local` routing.

---

## Prerequisites

- **Node.js** >= 20 (LTS)
- **Docker** & **Docker Compose** *(Recommend)*
  or native `sqld` on Linux. see [Running Without Docker](#running-without-docker)

---

## Quick Start

### 1. Install Dependencies & Configure Environment

```bash
npm install
cp .env.example .env
```

Update `ADMIN_API_KEY` in `.env` before deploying to any shared environment.

### 2. Generate Ed25519 Key Pair

```bash
npm run generate-keys
```

This creates:
- `keys/jwt_private.pem` (`0600`) - used by `sql-gw` to sign app tokens
- `keys/jwt_public.pem` (`0644`) - mounted read-only into `sqld` and used by `sql-gw` to verify tokens

Pass `--force` to overwrite existing keys.

### 3. Start `libSQL Server (sqld)`

```bash
docker compose up -d sqld
```

Verify `sqld` is healthy:

```bash
curl -i http://127.0.0.1:8080/health
```

### 4. Run the Gateway

Development (hot reload):

```bash
npm run dev
```

Production build:

```bash
npm run build
npm start
```

### Full Containerized Stack (`--profile full`)

To run both `sqld` and `sql-gw` inside Docker:

```bash
docker compose --profile full up -d --build
```

> **Production Network Hardening**: In `docker-compose.yml`, `127.0.0.1:8080` and `127.0.0.1:8081` are bound to loopback for local host development. When deploying with `--profile full`, remove the `ports` block on `sqld` and set `internal: true` on `sqld_internal` so port `8081` is unreachable from outside the internal Docker network.

---

## Running Without Docker

If you prefer running `sqld` and `sql-gw` directly on a Linux host without Docker:

### 1. Install `libSQL Server (sqld)`

#### Option A: Official Prebuilt Release (Fastest)

Run the official installer script for Linux (typically installs into `~/.local/bin` or `~/.cargo/bin`):

```bash
curl --proto '=https' --tlsv1.2 -LsSf https://github.com/tursodatabase/libsql/releases/latest/download/libsql-server-installer.sh | sh
```

Or download the release archive manually (`libsql-server-x86_64-unknown-linux-gnu.tar.xz` or `aarch64-unknown-linux-gnu.tar.xz`) from the [tursodatabase/libsql Releases](https://github.com/tursodatabase/libsql/releases) page and place `sqld` in your `PATH`:

```bash
tar -xf libsql-server-x86_64-unknown-linux-gnu.tar.xz
sudo install -m 0755 sqld /usr/local/bin/sqld
```

Verify the binary:

```bash
sqld --help
```

#### Option B: Build from Source

Requires a Rust toolchain (`rustup` / `cargo`) and native build dependencies (example for Debian/Ubuntu):

```bash
sudo apt update
sudo apt install -y build-essential clang libclang-dev protobuf-compiler libssl-dev pkg-config git cmake

git clone https://github.com/tursodatabase/libsql.git
cd libsql
cargo build --release -p sqld
sudo install -m 0755 target/release/sqld /usr/local/bin/sqld
```

### 2. Configure `sql-gw` & Generate Keys

From the `sql-gw` repository root:

```bash
npm install
cp .env.example .env
npm run generate-keys
```

Update `ADMIN_API_KEY` in `.env` before deploying to any shared environment. The default values in `.env.example` already point to `http://127.0.0.1:8080` (`SQLD_HTTP_URL`), `http://127.0.0.1:8081` (`SQLD_ADMIN_URL`), and `./keys/jwt_public.pem`.

### 3. Start `sqld` Natively

Create a data directory (outside the repository) and launch `sqld` with namespaces enabled, the default namespace disabled, and both HTTP and Admin listeners bound to loopback (`127.0.0.1`) so the Admin API (`8081`) is not exposed externally:

```bash
mkdir -p "$HOME/.local/share/sqld"

SQLD_NODE=primary \
SQLD_DB_PATH="$HOME/.local/share/sqld" \
SQLD_HTTP_LISTEN_ADDR="127.0.0.1:8080" \
SQLD_ADMIN_LISTEN_ADDR="127.0.0.1:8081" \
SQLD_AUTH_JWT_KEY_FILE="./keys/jwt_public.pem" \
sqld --enable-namespaces --disable-default-namespace
```

In a second terminal, verify `sqld` is healthy:

```bash
curl -i http://127.0.0.1:8080/health
```

### 4. Build & Start `sql-gw`

Development (hot reload):

```bash
npm run dev
```

Production build:

```bash
npm run build
npm start
```

### 5. Optional: Run as `systemd` Services (Production)

For persistent deployments on Linux, create dedicated service units so `sqld` stays bound to `127.0.0.1` and starts before `sql-gw`. Verify your binary paths with `which sqld` and `which node` first (adjust `ExecStart` if `sqld` is in `~/.local/bin` or `node` is installed elsewhere):

1. Create a system user and directories (assuming the repo lives at `/opt/sql-gw`):

```bash
sudo useradd --system --home /opt/sql-gw --shell /usr/sbin/nologin sqlgw
sudo mkdir -p /var/lib/sqld
sudo chown -R sqlgw:sqlgw /var/lib/sqld /opt/sql-gw
```

2. Create `/etc/systemd/system/sqld.service`:

```ini
[Unit]
Description=libSQL Server (sqld)
After=network.target

[Service]
Type=simple
User=sqlgw
Group=sqlgw
Environment=SQLD_NODE=primary
Environment=SQLD_DB_PATH=/var/lib/sqld
Environment=SQLD_HTTP_LISTEN_ADDR=127.0.0.1:8080
Environment=SQLD_ADMIN_LISTEN_ADDR=127.0.0.1:8081
Environment=SQLD_AUTH_JWT_KEY_FILE=/opt/sql-gw/keys/jwt_public.pem
ExecStart=/usr/local/bin/sqld --enable-namespaces --disable-default-namespace
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

3. Create `/etc/systemd/system/sql-gw.service`:

```ini
[Unit]
Description=sql-gw API Gateway
After=network.target sqld.service
Requires=sqld.service

[Service]
Type=simple
User=sqlgw
Group=sqlgw
WorkingDirectory=/opt/sql-gw
Environment=NODE_ENV=production
ExecStart=/usr/bin/node /opt/sql-gw/dist/src/index.js
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

4. Enable and start both services:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now sqld sql-gw
sudo systemctl status sqld sql-gw
```

---

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `NODE_ENV` | `development` | `development`, `production`, or `test` |
| `HOST` | `0.0.0.0` | Fastify bind address |
| `PORT` | `3000` | Fastify listen port |
| `LOG_LEVEL` | `info` | Pino log level (`fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`) |
| `SQLD_HTTP_URL` | `http://127.0.0.1:8080` | `sqld` data-plane HTTP URL |
| `SQLD_ADMIN_URL` | `http://127.0.0.1:8081` | `sqld` admin-plane HTTP URL |
| `SQLD_NAMESPACE_DOMAIN` | `sqld.local` | Virtual domain suffix used in `Host` header routing |
| `JWT_PRIVATE_KEY_PATH` | `./keys/jwt_private.pem` | Path to Ed25519 PKCS8 private key |
| `JWT_PUBLIC_KEY_PATH` | `./keys/jwt_public.pem` | Path to Ed25519 SPKI public key |
| `JWT_ISSUER` | `sql-gw` | Expected JWT `iss` claim |
| `JWT_DEFAULT_EXPIRES_IN` | `30d` | Default app token TTL |
| `ADMIN_API_KEY` | - | Secret for `x-admin-key` header (min 16 chars) |
| `CLIENT_CACHE_MAX` | `5000` | Max cached `@libsql/client` instances in LRU |
| `CLIENT_CACHE_TTL_MS` | `600000` | Idle TTL (ms) for cached clients |
| `HTTP_POOL_CONNECTIONS` | `256` | Max concurrent connections in `undici.Pool` |
| `RATE_LIMIT_MAX` | `1000` | Max requests per tenant/IP per window |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate limit window duration (ms) |

---

## API Reference

### Health

- **`GET /health`** - Returns server status, uptime, and `clientPool` stats.

### Control Plane (`/admin/apps`)

Requires header: `x-admin-key: <ADMIN_API_KEY>`

- **`POST /admin/apps`**
  - Body: `{ "appId": "app-alpha", "expiresIn": "30d" }` (`appId`: 3–63 lowercase alphanumeric or hyphens; `expiresIn` optional)
  - Response (`201`): `{ "appId": "app-alpha", "namespace": "app-alpha", "token": "<JWT>", "expiresIn": "30d" }`
- **`GET /admin/apps/:appId?expiresIn=:expiresIn`** (`expiresIn` optional)
  - Response (`201`): `{ "appId": "app-alpha", "namespace": "app-alpha", "token": "<JWT>", "expiresIn": "30d" }`
- **`DELETE /admin/apps/:appId`**
  - Evicts cached clients and deletes the `sqld` namespace.
  - Response (`200`): `{ "deleted": true, "appId": "app-alpha", "namespace": "app-alpha" }`

### Data Plane (`/api/db`)

Requires header: `Authorization: Bearer <APP_JWT>`

- **`POST /api/db/schema`**
  - Runs 1–50 DDL statements atomically in a write batch (`CREATE TABLE`, `CREATE INDEX`, `CREATE UNIQUE INDEX`, `ALTER TABLE`, `DROP TABLE`, `DROP INDEX`, `CREATE VIEW`, `DROP VIEW`).
  - Body: `{ "statements": ["CREATE TABLE IF NOT EXISTS ..."] }`
- **`POST /api/db/query`**
  - Single parameterized query (`SELECT`, `INSERT`, `UPDATE`, `DELETE`, `WITH`):
    ```json
    { "sql": "SELECT id, email FROM users WHERE email = ?", "args": ["alice@alpha.dev"] }
    ```
  - Transactional batch:
    ```json
    {
      "mode": "write",
      "statements": [
        { "sql": "INSERT INTO users (email) VALUES (?)", "args": ["bob@alpha.dev"] },
        { "sql": "UPDATE users SET role = ? WHERE email = ?", "args": ["owner", "bob@alpha.dev"] }
      ]
    }
    ```

---

## Security & Isolation

- **Cryptographic Namespace Scoping**: JWTs are signed with `EdDSA` (`Ed25519`) and carry both `ns` and `p.rw.ns`. Both `sql-gw` and `sqld` enforce the token's namespace scope.
- **SQL Guard (`src/libsql/sql-guard.ts`)**: Rejects stacked multi-statements, `PRAGMA`, `ATTACH`, `DETACH`, `VACUUM`, `LOAD_EXTENSION`, `REINDEX`, manual transaction control (`BEGIN`/`COMMIT`/`ROLLBACK`/`SAVEPOINT`), and direct `sqlite_master`/`sqlite_schema` access.

---

## End-to-End `curl` Verification

> **Windows PowerShell note**: Use `curl.exe` instead of `curl` (which is an alias for `Invoke-WebRequest`), and pipe JSON via `--data-binary @-` to avoid quote stripping.

```bash
export ADMIN_KEY="change-me-super-secret-admin-key"
export BASE="http://127.0.0.1:3000"

# 1. Create App Alpha & App Beta
ALPHA_JWT=$(curl -s -X POST "$BASE/admin/apps" \
  -H "Content-Type: application/json" \
  -H "x-admin-key: $ADMIN_KEY" \
  -d '{"appId":"app-alpha"}' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).token")

BETA_JWT=$(curl -s -X POST "$BASE/admin/apps" \
  -H "Content-Type: application/json" \
  -H "x-admin-key: $ADMIN_KEY" \
  -d '{"appId":"app-beta"}' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).token")

# 2. Create a table in App Alpha
curl -s -X POST "$BASE/api/db/schema" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $ALPHA_JWT" \
  -d '{"statements":["CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, role TEXT NOT NULL)"]}'

# 3. Insert & query in App Alpha
curl -s -X POST "$BASE/api/db/query" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $ALPHA_JWT" \
  -d '{"sql":"INSERT INTO users (email, role) VALUES (?, ?)","args":["alice@alpha.dev","admin"]}'

curl -s -X POST "$BASE/api/db/query" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $ALPHA_JWT" \
  -d '{"sql":"SELECT id, email, role FROM users WHERE email = ?","args":["alice@alpha.dev"]}'

# 4. Verify App Beta cannot see App Alpha's table (returns 400: no such table: users)
curl -s -X POST "$BASE/api/db/query" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $BETA_JWT" \
  -d '{"sql":"SELECT * FROM users"}'

# 5. Clean up namespaces
curl -s -X DELETE "$BASE/admin/apps/app-alpha" -H "x-admin-key: $ADMIN_KEY"
curl -s -X DELETE "$BASE/admin/apps/app-beta" -H "x-admin-key: $ADMIN_KEY"
```
