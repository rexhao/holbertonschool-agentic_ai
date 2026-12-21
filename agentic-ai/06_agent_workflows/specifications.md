# Specifications: Task Planner Watcher

## 1. Purpose

The Task Planner Watcher continuously monitors a list of scheduled tasks stored in `tasks.json` and reports the next pending action to an operator through the console. Every 5 seconds, it reads the current state of the task list and displays the action of the first task whose status is `pending`. The service runs inside a Docker container to mirror production execution.

## 2. Glossary

- **Task**: A single scheduled unit of work recorded in `tasks.json`.
- **Action**: The business name of the operation to perform for a task (for example, `sync_database` or `clear_cache`).
- **Status**: The current lifecycle state of a task (for example, `pending` or `done`).
- **First pending task**: The earliest task in the order of `tasks.json` whose status equals `pending`.
- **Polling cycle**: One read of `tasks.json` followed by one console output.
- **Console**: The standard output stream visible to the operator running the container.

## 3. Scope

### In scope
- Reading `tasks.json` immediately on startup and then every 5 seconds.
- Identifying the first task with status `pending`.
- Displaying that task's action in the console with a timestamp.
- Packaging and running the service inside Docker, with `tasks.json` mounted from the host.

### Out of scope
- Executing the task's action.
- Modifying, updating, or deleting entries in `tasks.json`.
- Providing a web interface, API, or database.
- Authentication, user management, or notifications outside the console.

## 4. Business entities

- **Task**
  - Identifier
  - Action
  - Status

## 5. User stories

### US-001: Poll the task list every 5 seconds
**Priority:** Must

As an operator, I want the service to read `tasks.json` every 5 seconds, so that I always see the current next pending action without restarting the service.

**Acceptance criteria:**
- Given `tasks.json` exists and is readable, when the service starts, then it reads the file and displays the result immediately, without waiting.
- Given the service has started, when 5 seconds have elapsed since the previous polling cycle, then it performs another polling cycle, repeating every 5 seconds until stopped.
- Given `tasks.json` is updated while the service is running, when the next polling cycle occurs, then the service reads the updated contents rather than cached data.

**Edge cases:**
- `tasks.json` is missing, unreadable, or malformed during a cycle: the service logs an error and retries on the next 5-second cycle. It does not terminate.

### US-002: Display the action of the first pending task
**Priority:** Must

As an operator, I want the service to display the action of the first task with status `pending` in the console, so that I know which task is next in line.

**Acceptance criteria:**
- Given `tasks.json` contains multiple tasks with status `pending`, when a polling cycle runs, then only the action of the first `pending` task in file order is displayed in the console.
- Given `tasks.json` contains `done` tasks before a `pending` task, when a polling cycle runs, then the `done` tasks are ignored and the action of the first `pending` task is displayed.
- Given a polling cycle displays a task, when the line is printed, then it contains a timestamp followed by the action name, in the format `YYYY-MM-DD HH:MM:SS <action>`.

**Edge cases:**
- No task has status `pending` (the list is empty, or every task is `done`): the console prints the fixed message `No pending tasks` on each cycle, with the same timestamp format.
- A `pending` task has a missing or empty action: the task is skipped, an error is logged, and the next `pending` task with a valid action is displayed. If no such task exists, the no-pending message is printed.
- Status matching is exact and case-sensitive: only the value `pending` matches. `Pending` and `PENDING` do not match.

### US-003: Run the service inside Docker
**Priority:** Must

As an operator, I want the service to run inside a Docker container, so that it executes in an isolated, reproducible production-like environment.

**Acceptance criteria:**
- Given the container is started, when the service runs, then console output is visible in the container logs.
- Given `tasks.json` is edited on the host, when the next polling cycle runs, then the container displays the result based on the edited file, without rebuilding the image.
- Given the container receives a stop signal, when the signal is received, then the service exits within 1 second, without waiting for the current 5-second interval to finish.

## 6. Business rules

- **BR-001**: The polling interval is 5 seconds. The first read happens immediately on startup.
- **BR-002**: Only tasks with status `pending` (exact match) are eligible for display.
- **BR-003**: When multiple tasks are `pending`, selection follows their order in `tasks.json` (first valid match wins).
- **BR-004**: The service is read-only with respect to `tasks.json`; it must never modify the file.
- **BR-005**: Errors that occur during a cycle are logged and do not stop the service, except for a stop signal.

## 7. Non-functional requirements

- **NFR-001**: Each polling cycle occurs at a 5-second interval, measured from the previous cycle.
- **NFR-002**: The service runs continuously without manual intervention until it receives a stop signal.
- **NFR-003**: The service runs inside a Docker container, with console output written to standard output.
- **NFR-004**: On a stop signal, the service exits within 1 second.

## 8. Open questions

None.

## 9. Handoff status

**READY**: all open questions are resolved. The Developer Agent may start from this specification.
