# QA Audit Report: Task 3 (Task Watcher)

## 1. Verdict

**FAIL (BLOCKED FOR PRODUCTION)**

| Severity | Count |
| --- | --- |
| CRITICAL | 2 |
| HIGH | 4 |
| MEDIUM | 6 |
| LOW | 3 |
| **Total** | **15** |

Compliant checks verified (no defect): exact Node.js version pinning (24.19.0) matches between `package.json:8` and `Dockerfile:1` (with immutable `@sha256:` digest); zero third-party runtime dependencies; exact case-sensitive pending status matching (`index.js:42`); read-only `:ro` flag on the bind mount (`docker-compose.yml:7`); non-overlapping sequential `setTimeout` scheduling (`index.js:77-86`); exec-form `CMD ["node", "index.js"]` (`Dockerfile:7`).

---

## 2. Findings Table

| ID | Severity | Category | File:Line | Title |
| --- | --- | --- | --- | --- |
| QA-001 | CRITICAL | Docker | `Dockerfile:1-7` | Container runs as root (uid=0) with no `USER` directive or `COPY --chown` |
| QA-002 | CRITICAL | JS | `index.js:47-54, 63-66` | Log injection and ANSI escape sequence injection via unsanitized `task.action` and `task.id` |
| QA-003 | HIGH | JS | `index.js:23-25` | Unbounded `readFile` and missing regular-file check cause OOM crash (SIGABRT) and FIFO hang DoS |
| QA-004 | HIGH | Compose | `docker-compose.yml:1-7` | Missing `cap_drop: ["ALL"]` and `security_opt: ["no-new-privileges:true"]` |
| QA-005 | HIGH | Compose | `docker-compose.yml:1-7` | Writable container root filesystem (`read_only: true` missing) |
| QA-006 | HIGH | Compose / Spec | `docker-compose.yml:7` | Single-file bind mount permanently breaks on delete/recreate or atomic replace (`mv`) |
| QA-007 | MEDIUM | Compose | `docker-compose.yml:1-7` | Missing resource limits (`mem_limit`, `cpus`, `pids_limit`) and `init: true` |
| QA-008 | MEDIUM | Docker | `Dockerfile:1` | Unnecessary shell and package managers (`sh`, `apk`, `npm`, `yarn`, `corepack`) in 230MB runtime image |
| QA-009 | MEDIUM | JS | `index.js:82-85, 104-107` | Uncaught promise rejection surface in async `setTimeout` callback and startup IIFE |
| QA-010 | MEDIUM | JS | `index.js:68-69` | Error logs disclose full internal filesystem paths and raw OS error details |
| QA-011 | MEDIUM | JS | `index.js:88-99` | Synchronous `process.exit(0)` risks truncating buffered logs and aborting active cycles |
| QA-012 | MEDIUM | Docker / Compose | `Dockerfile:1-7`, `docker-compose.yml:1-7` | Missing container `HEALTHCHECK` |
| QA-013 | LOW | JS | `index.js:24-25` | UTF-8 BOM-prefixed `tasks.json` fails JSON parsing |
| QA-014 | LOW | JS | `index.js:38-50` | Weak task element and `task.id` type validation (`[]` accepted as object; `id=[object Object]` / `id=null`) |
| QA-015 | LOW | Docker | `.dockerignore:1-4` | Incomplete `.dockerignore` fails to exclude `.env`, `.env.*`, logs, `node_modules`, and local secrets |

---

## 3. Detailed Findings

### QA-001: Container Runs as root (uid=0)

- **Severity:** CRITICAL
- **Location:** `Dockerfile:1-7`
- **Evidence / Breakage Scenario:**

  ```dockerfile
  FROM node:24.19.0-alpine@sha256:d32cdf619f63fe0471182d08996dd516c6275bb5fd31ae06e55a570bd9e1ad43
  WORKDIR /app
  COPY package.json index.js ./
  CMD ["node", "index.js"]
  ```

  Observed inside the running container:

  ```text
  uid=0(root) gid=0(root) groups=0(root),...
  PID 1 root MainThread {MainThread} node index.js
  drwxr-xr-x 1 root root 4096 .
  -rw-r--r-- 1 root root 2696 index.js
  -rw-r--r-- 1 root root  211 package.json
  ```

  `docker inspect` confirms `"User": ""`.

- **Impact:** Any runtime compromise grants immediate root privileges inside the container, dramatically increasing container-escape and host-pivot blast radius.
- **Required Remediation:** Copy files with non-root ownership and drop privileges before `CMD`:

  ```dockerfile
  COPY --chown=node:node package.json index.js ./
  USER node
  ```

---

### QA-002: Log Injection and ANSI Escape Sequence Injection via `task.action` and `task.id`

- **Severity:** CRITICAL
- **Location:** `index.js:47-54`, `index.js:63-66`
- **Evidence / Breakage Scenario:**

  `index.js` lines 46-54:

  ```javascript
  if (typeof task.action !== 'string' || task.action.trim().length === 0) {
    const taskLabel = task.id !== undefined ? `id=${task.id}` : `index=${index}`;
    console.error(
      `${formatTimestamp()} Error: pending task (${taskLabel}) has a missing or empty action; skipping.`
    );
    continue;
  }
  return task.action;
  ```

  `index.js` lines 63-66:

  ```javascript
  const nextAction = findFirstPendingAction(tasks);
  const message = nextAction !== null ? nextAction : 'No pending tasks';
  console.log(`${formatTimestamp()} ${message}`);
  ```

  Injecting `"action": "sync_database\n2099-01-01 00:00:00 forged\u001b[31mRED\u001b[0m\rOVERWRITE"` produced raw stdout:

  ```text
  2026-12-21 16:14:55 sync_database
  2099-01-01 00:00:00 forged\u001b[31mRED\u001b[0m\rOVERWRITE
  ```

  Injecting `"id": "1\n2099-01-01 00:00:00 forged_err\u001b[31mRED\u001b[0m"` with `"action": ""` produced raw stderr:

  ```text
  2026-12-21 16:14:55 Error: pending task (id=1
  2099-01-01 00:00:00 forged_err\u001b[31mRED\u001b[0m) has a missing or empty action; skipping.
  ```

- **Impact:** Attackers controlling `tasks.json` can forge arbitrary timestamped log lines to deceive operators and SIEM parsers, and inject terminal escape sequences (title manipulation, cursor overwrite, OSC exploits) into operator consoles.
- **Required Remediation:** Strip ANSI escape sequences and all ASCII/Unicode control characters (`\x00-\x1F`, `\x7F-\x9F`, including `\r` and `\n`) from both `task.action` and `task.id` before logging, and re-verify that the sanitized `task.action.trim()` is non-empty.

---

### QA-003: Unbounded `readFile` and Missing Regular-File Check (OOM Crash / FIFO Hang DoS)

- **Severity:** HIGH
- **Location:** `index.js:23-25`
- **Evidence / Breakage Scenario:**

  `index.js` lines 23-25:

  ```javascript
  async function readTasks(filePath) {
    const rawContent = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(rawContent);
  ```

  1. Replacing `tasks.json` with a symlink to `/dev/zero` (tested with `--max-old-space-size=128`) crashed the process in ~65ms with SIGABRT (V8 heap allocation failure: `Mark-Compact 127.6 (212.3) -> 110.8 (276.0) MB ... allocation failed`).
  2. Replacing `tasks.json` with a named pipe (`mkfifo tasks.json`) blocked `open()` indefinitely; the process failed to exit on SIGTERM for more than 30 seconds until SIGKILL.

- **Impact:** A hostile or corrupted oversized file, character device symlink, or FIFO causes immediate OOM termination (violating BR-005 / NFR-002) or permanently wedges the watcher and prevents graceful shutdown (violating NFR-004).
- **Required Remediation:** Open with `fs.open(filePath, constants.O_RDONLY | constants.O_NONBLOCK)` (or verify via `fstat()` on the opened descriptor to avoid TOCTOU), reject non-regular files (`!stats.isFile()`), and enforce a strict maximum byte limit (e.g., `MAX_TASKS_FILE_BYTES = 1024 * 1024`, reading at most `MAX_TASKS_FILE_BYTES + 1` bytes and throwing if exceeded).

---

### QA-004: Missing `cap_drop: ["ALL"]` and `security_opt: ["no-new-privileges:true"]`

- **Severity:** HIGH
- **Location:** `docker-compose.yml:1-7`
- **Evidence / Breakage Scenario:**

  `docker-compose.yml` lines 1-7:

  ```yaml
  services:
    task-watcher:
      build:
        context: .
        dockerfile: Dockerfile
      volumes:
        - ./tasks.json:/app/tasks.json:ro
  ```

  Observed via `docker inspect` and `/proc/1/status` inside the running container:

  ```text
  SecurityOpt: null
  CapDrop: null
  CapPrm: 00000000a80425fb
  CapEff: 00000000a80425fb
  NoNewPrivs: 0
  ```

- **Impact:** The container retains Docker's default 14 Linux capabilities (including `CAP_CHOWN`, `CAP_SETUID`, `CAP_SETGID`, `CAP_NET_RAW`, `CAP_SYS_CHROOT`) and permits setuid/capability privilege escalation via `execve`.
- **Required Remediation:** Add to `services.task-watcher` in `docker-compose.yml`:

  ```yaml
  cap_drop:
    - ALL
  security_opt:
    - no-new-privileges:true
  ```

---

### QA-005: Writable Container Root Filesystem (`read_only: true` Missing)

- **Severity:** HIGH
- **Location:** `docker-compose.yml:1-7`
- **Evidence / Breakage Scenario:** `docker inspect` reports `"ReadonlyRootfs": false`. The service only reads a mounted file and writes to stdout/stderr; it has no need to write anywhere on disk.
- **Impact:** If exploited, an attacker can overwrite `/app/index.js`, stage malicious payloads, or persist artifacts inside the container filesystem.
- **Required Remediation:** Add `read_only: true` to `services.task-watcher` in `docker-compose.yml`.

---

### QA-006: Single-File Bind Mount Permanently Breaks on Delete/Recreate or Atomic Replace

- **Severity:** HIGH
- **Location:** `docker-compose.yml:7`
- **Evidence / Breakage Scenario:**

  `docker-compose.yml` lines 6-7:

  ```yaml
  volumes:
    - ./tasks.json:/app/tasks.json:ro
  ```

  Reproduced live in Docker:

  1. **Delete and recreate:** After `rm -f ./tasks.json` and recreating `./tasks.json` with `[{"id":99,"action":"recreated_task","status":"pending"}]`, the container permanently failed on every subsequent cycle:

     ```text
     2026-12-21 08:14:13 sync_database
     2026-12-21 08:14:18 Error reading /app/tasks.json: ENOENT: no such file or directory, open '/app/tasks.json'
     2026-12-21 08:14:23 Error reading /app/tasks.json: ENOENT: no such file or directory, open '/app/tasks.json'
     ```

  2. **Atomic editor/script replace** (`mv tasks.json.tmp tasks.json`): the container permanently entered ENOENT instead of picking up `atomic_replaced_task`:

     ```text
     2026-12-21 08:15:53 sync_database
     2026-12-21 08:15:58 Error reading /app/tasks.json: ENOENT: no such file or directory, open '/app/tasks.json'
     ```

  On native Linux hosts, single-file bind mounts stay bound to the unlinked old inode and silently serve stale data forever.

- **Impact:** Violates `specifications.md` US-001 (recovery after missing file), US-003 (host edits picked up without restarting/rebuilding), and BR-005. Standard editors (vim, `sed -i`, atomic writers) break the container until manual restart.
- **Required Remediation:** Mount a dedicated host data directory read-only (e.g., `./data:/data:ro`) and configure `TASKS_FILE_PATH` (e.g., via env or `/data/tasks.json`) so path resolution traverses the directory inode on every polling cycle.

---

### QA-007: Missing Resource Limits (`mem_limit`, `cpus`, `pids_limit`) and `init: true`

- **Severity:** MEDIUM
- **Location:** `docker-compose.yml:1-7`
- **Evidence / Breakage Scenario:** `docker inspect` confirms:

  ```text
  "Memory": 0,
  "NanoCpus": 0,
  "PidsLimit": null,
  "Init": null
  ```

  Additionally, `node index.js` runs directly as PID 1 without a lightweight init reaper (`init: true`).

- **Impact:** Unbounded memory, CPU, and PID allocation allows a single compromised or misbehaving container (e.g., via QA-003) to starve the host. Running without `init: true` leaves PID 1 without zombie-reaping guarantees.
- **Required Remediation:** Add explicit limits and an init reaper in `docker-compose.yml`:

  ```yaml
  init: true
  mem_limit: 128m
  cpus: "0.5"
  pids_limit: 64
  ```

---

### QA-008: Unnecessary Runtime Attack Surface and 230MB Image Footprint

- **Severity:** MEDIUM
- **Location:** `Dockerfile:1`
- **Evidence / Breakage Scenario:** `docker images` and a container binary audit of the built image:

  ```text
  qa-audit-test-task-watcher   latest   230MB
  /bin/sh
  /usr/local/bin/npm
  /usr/local/bin/yarn
  /usr/local/bin/corepack
  /sbin/apk
  ```

  The base image retains a shell, `apk`, `npm`, `yarn` (5.48MB layer), `corepack`, and `docker-entrypoint.sh` for a zero-dependency 110-line Node.js script.

- **Impact:** Enlarges the CVE surface and provides living-off-the-land tooling (`sh`, `apk`, `npm`) if the application is compromised.
- **Required Remediation:** Either migrate to a digest-pinned distroless Node.js 24.19.0 image (if a matching exact patch tag is available) or remove unused package managers (`npm`, `yarn`, `corepack`, `apk` cache/tools) in a hardened multi-stage build while keeping the exact 24.19.0 patch pin and `@sha256:` digest.

---

### QA-009: Uncaught Promise Rejection Surface in Async Timer and Startup IIFE

- **Severity:** MEDIUM
- **Location:** `index.js:82-85`, `index.js:104-107`
- **Evidence / Breakage Scenario:**

  `index.js` lines 82-86:

  ```javascript
  timer = setTimeout(async () => {
    await runPollingCycle(TASKS_FILE_PATH);
    scheduleNextCycle();
  }, POLL_INTERVAL_MS);
  ```

  `index.js` lines 104-107:

  ```javascript
  (async () => {
    await runPollingCycle(TASKS_FILE_PATH);
    scheduleNextCycle();
  })();
  ```

  Neither async function attaches a `.catch()` handler, and the `console.error` inside `runPollingCycle`'s catch block (`index.js:69`) is itself unguarded (e.g., `EPIPE` on closed stderr). In Node.js 24, an unhandled rejection terminates the process.

- **Impact:** Any unexpected error escaping `runPollingCycle` or `scheduleNextCycle` crashes the watcher instead of surviving per BR-005.
- **Required Remediation:** Extract a single `executeCycle()` helper that wraps both `runPollingCycle` and `scheduleNextCycle` in try/catch (or attach `.catch(...)` handlers), and register a defensive `process.on('unhandledRejection', ...)` handler that logs safely without crashing.

---

### QA-010: Internal Filesystem Path and Raw Error Disclosure in Logs

- **Severity:** MEDIUM
- **Location:** `index.js:68-69`
- **Evidence / Breakage Scenario:**

  `index.js` lines 67-70:

  ```javascript
  } catch (error) {
    const details = error instanceof Error ? error.message : String(error);
    console.error(`${formatTimestamp()} Error reading ${filePath}: ${details}`);
  }
  ```

  Observed stderr on missing file:

  ```text
  2026-12-21 16:14:51 Error reading /private/tmp/qa-audit-sandbox.3VzFtb/tasks.json: ENOENT: no such file or directory, open '/private/tmp/qa-audit-sandbox.3VzFtb/tasks.json'
  ```

- **Impact:** Leaks full internal host/container filesystem paths twice per error line and outputs raw OS/parser messages. These may also echo hostile file fragments, as seen in the BOM parse output `Unexpected token '', "[{"id":1,"... is not valid JSON`.
- **Required Remediation:** Log only the basename (`tasks.json`) and a mapped, sanitized error category/code (e.g., `ENOENT`, `EACCES`, `EISDIR`, `INVALID_JSON`, `INVALID_SCHEMA`, `FILE_TOO_LARGE`) without echoing raw file paths or raw input snippets.

---

### QA-011: Synchronous `process.exit(0)` Risks Output Truncation and Unsafe Cycle Abort

- **Severity:** MEDIUM
- **Location:** `index.js:88-99`
- **Evidence / Breakage Scenario:**

  `index.js` lines 88-99:

  ```javascript
  const shutdown = () => {
    if (stopped) {
      return;
    }
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    process.exit(0);
  };
  ```

  Calling `process.exit(0)` synchronously terminates the event loop immediately without letting buffered non-TTY stdout/stderr pipe writes drain, and without allowing an active `runPollingCycle` to close its file descriptor cleanly.

- **Impact:** Container log collectors attached via pipes can receive truncated or dropped final log lines on shutdown.
- **Required Remediation:** Clear the timer, abort any in-flight read via an `AbortController`, set `process.exitCode = 0`, remove signal listeners, and let the event loop exit naturally (with a short fallback timer, e.g., 500ms `.unref()`, to guarantee under 1s exit per NFR-004).

---

### QA-012: Missing Container HEALTHCHECK

- **Severity:** MEDIUM
- **Location:** `Dockerfile:1-7`, `docker-compose.yml:1-7`
- **Evidence / Breakage Scenario:** `docker inspect` confirms `"Healthcheck": null`. Neither the Dockerfile nor `docker-compose.yml` defines a healthcheck.
- **Impact:** Docker and orchestrators mark the container as running even if the watcher is wedged (e.g., FIFO block in QA-003) or stuck in permanent ENOENT (QA-006).
- **Required Remediation:** Add a `HEALTHCHECK` in the Dockerfile (or `healthcheck` in `docker-compose.yml`) that verifies the watcher process is alive and the tasks file is accessible within the polling SLA.

---

### QA-013: UTF-8 BOM-Prefixed `tasks.json` Fails Parsing

- **Severity:** LOW
- **Location:** `index.js:24-25`
- **Evidence / Breakage Scenario:** Writing `\uFEFF[{"id":1,"action":"bom_task","status":"pending"}]` to `tasks.json` caused `JSON.parse` to reject valid BOM-prefixed UTF-8 JSON:

  ```text
  Error reading .../tasks.json: Unexpected token '', "[{"id":1,"... is not valid JSON
  ```

- **Impact:** Valid JSON files saved with a UTF-8 BOM (common on Windows editors and tools) fail every polling cycle.
- **Required Remediation:** Strip a leading `\uFEFF` character before calling `JSON.parse` (`rawContent.replace(/^\uFEFF/, '')`).

---

### QA-014: Weak Task Element and `task.id` Type Validation

- **Severity:** LOW
- **Location:** `index.js:38-50`
- **Evidence / Breakage Scenario:**

  `index.js` lines 38-50:

  ```javascript
  if (task === null || typeof task !== 'object') {
    continue;
  }
  if (task.status !== 'pending') {
    continue;
  }
  if (typeof task.action !== 'string' || task.action.trim().length === 0) {
    const taskLabel = task.id !== undefined ? `id=${task.id}` : `index=${index}`;
    console.error(
      `${formatTimestamp()} Error: pending task (${taskLabel}) has a missing or empty action; skipping.`
    );
  ```

  - `typeof [] === 'object'`, so nested arrays pass line 38.
  - A non-primitive `task.id` (e.g., `{"nested": 1}`) logs `id=[object Object]`; `null` logs `id=null`.

- **Impact:** Produces malformed or ambiguous diagnostic logs and relies on implicit property coercion instead of explicit plain-object and own-property checks.
- **Required Remediation:** Reject arrays (`Array.isArray(task)`), read own properties (`Object.hasOwn(task, 'status')` / `Object.hasOwn(task, 'action')`), and only format `id=` when `typeof task.id === 'string' || typeof task.id === 'number'`; otherwise fall back to `index=${index}`.

---

### QA-015: Incomplete `.dockerignore`

- **Severity:** LOW
- **Location:** `.dockerignore:1-4`
- **Evidence / Breakage Scenario:**

  `.dockerignore` lines 1-4:

  ```text
  .git
  .github
  specifications.md
  tasks.json
  ```

  Excludes only 4 paths. Local `.env`, `.env.*`, `*.log`, `node_modules`, `*.pem`, `*.key`, `.DS_Store`, `Dockerfile`, and `docker-compose.yml` are all transmitted into the Docker build context.

- **Impact:** Increases the risk of leaking local secrets or sensitive artifacts into the Docker build daemon context or future `COPY . .` instructions.
- **Required Remediation:** Adopt an allowlist, or expand `.dockerignore` to exclude `.env`, `.env.*`, `*.log`, `node_modules`, `*.pem`, `*.key`, `.DS_Store`, `Dockerfile`, and `docker-compose.yml`.

---

## 4. Breakage Test Results

| # | Scenario | Status | Observed Output / Evidence |
| --- | --- | --- | --- |
| 1 | Delete `tasks.json` while running (Local + Docker bind mount) | PASS (Local) / FAIL (Docker) | Local: logged ENOENT, survived, and recovered with `recovered_task` once recreated. Also survived EACCES and EISDIR. Docker (`docker-compose.yml`): after `rm -f tasks.json` and recreating it (and separately after atomic `mv tasks.json.tmp tasks.json`), the container permanently logged `ENOENT: no such file or directory, open '/app/tasks.json'` on every subsequent cycle and never recovered (QA-006). |
| 2 | Corrupt `tasks.json` (`{invalid json`, `""`, BOM, non-array) | PARTIAL FAIL | Survived `{invalid json`, `""`, whitespace-only, `{}`, and `null`, and recovered locally. Failed on valid UTF-8 BOM-prefixed JSON (`Unexpected token ''`, QA-013). Crashed (SIGABRT OOM in ~65ms) on symlink to `/dev/zero` and hung for more than 30s on FIFO (QA-003). |
| 3 | Hostile payload (newline forging + ANSI escapes) | FAIL | Both stdout (`task.action`) and stderr (`task.id`) emitted raw `\n`, `\r`, and `\u001b[31m...\u001b[0m` sequences verbatim, successfully forging timestamped log entries (`2099-01-01 00:00:00 forged`) (QA-002). |
| 4 | Root user and container hardening check | FAIL | Running container executes PID 1 as `uid=0(root) gid=0(root)`, `CapEff: 00000000a80425fb`, `NoNewPrivs: 0`, `ReadonlyRootfs: false`, `Memory: 0`, `NanoCpus: 0`, `PidsLimit: null`, `Healthcheck: null` (QA-001, QA-004, QA-005, QA-007, QA-012). |
| 5 | Image size and layer audit | FAIL | Built image is 230MB (9.31MB Alpine + 156MB Node + 5.48MB Yarn + app layers) and retains `/bin/sh`, `/sbin/apk`, `/usr/local/bin/npm`, `/usr/local/bin/yarn`, `/usr/local/bin/corepack`. `.dockerignore` omits `.env`, `*.log`, and secret patterns (QA-008, QA-015). |
| 6 | Signal termination (SIGTERM / SIGINT, idle and active cycle) | PARTIAL FAIL | Idle: local SIGINT exited in 9ms (code=0), local SIGTERM in 6ms (code=0), Docker `docker stop` in 167ms (code=0). Active cycle (35MB JSON): exited in 12ms (code=0) via abrupt synchronous `process.exit(0)` (QA-011). Active cycle (FIFO): hung for more than 30s ignoring SIGTERM until SIGKILL (QA-003). |

---

## 5. Handoff Decision

**REJECTED: returned to Developer Agent.**

Production release is BLOCKED until all CRITICAL and HIGH findings are remediated and verified on re-audit.

- **Blocking (CRITICAL, must fix):** QA-001, QA-002
- **Blocking (HIGH, must fix):** QA-003, QA-004, QA-005, QA-006
- **Tracked before release (MEDIUM, remediate prior to sign-off):** QA-007, QA-008, QA-009, QA-010, QA-011, QA-012
- **Hardening hygiene (LOW):** QA-013, QA-014, QA-015

Do not request a re-audit until QA-001 through QA-006 (and preferably QA-007 through QA-015) are patched by the Developer Agent.
