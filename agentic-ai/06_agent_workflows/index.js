import { constants } from 'node:fs';
import { open, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const POLL_INTERVAL_MS = 5000;
const SHUTDOWN_TIMEOUT_MS = 500;
const MAX_TASKS_FILE_BYTES = 1024 * 1024;
const READ_CHUNK_SIZE = 16 * 1024;
const TASKS_FILE_PATH = path.resolve(
  process.env.TASKS_FILE_PATH || path.resolve(process.cwd(), 'tasks.json')
);
const TASKS_FILE_NAME = path.basename(TASKS_FILE_PATH);
const HEARTBEAT_FILE_PATH = process.env.HEARTBEAT_FILE_PATH
  ? path.resolve(process.env.HEARTBEAT_FILE_PATH)
  : null;

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const ANSI_ESCAPE_REGEX =
  /(?:\x1B\[[0-?]*[ -/]*[@-~]|\x9B[0-?]*[ -/]*[@-~]|\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)|\x9D[^\x07\x1B\x9C]*(?:\x07|\x1B\\|\x9C)|\x1B[PX^_][^\x1B]*\x1B\\|\x1B[@-Z\\-_])/g;
const CONTROL_CHAR_REGEX =
  /[\x00-\x1F\x7F-\x9F\u2028\u2029\u202A-\u202E\u2066-\u2069\u061C\u200E\u200F]/g;

class CodedError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function padTwoDigits(value) {
  return String(value).padStart(2, '0');
}

function formatTimestamp(date = new Date()) {
  const year = date.getFullYear();
  const month = padTwoDigits(date.getMonth() + 1);
  const day = padTwoDigits(date.getDate());
  const hours = padTwoDigits(date.getHours());
  const minutes = padTwoDigits(date.getMinutes());
  const seconds = padTwoDigits(date.getSeconds());

  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

function sanitizeLogValue(value) {
  return String(value)
    .replace(ANSI_ESCAPE_REGEX, '')
    .replace(CONTROL_CHAR_REGEX, '');
}

function safeLogOut(message) {
  try {
    console.log(message);
  } catch {
    // Ignore stream write errors (e.g., EPIPE) to keep the watcher alive.
  }
}

function safeLogError(message) {
  try {
    console.error(message);
  } catch {
    // Ignore stream write errors (e.g., EPIPE) to keep the watcher alive.
  }
}

function mapErrorCode(error) {
  if (error instanceof SyntaxError) {
    return 'INVALID_JSON';
  }

  if (error && typeof error === 'object' && typeof error.code === 'string') {
    const knownCodes = new Set([
      'ENOENT',
      'EACCES',
      'EPERM',
      'EISDIR',
      'ENOTDIR',
      'ENXIO',
      'ELOOP',
      'NOT_REGULAR_FILE',
      'FILE_TOO_LARGE',
      'INVALID_ENCODING',
      'INVALID_SCHEMA',
      'ABORT_ERR',
    ]);

    if (knownCodes.has(error.code)) {
      return error.code;
    }
  }

  return 'READ_ERROR';
}

async function readBoundedRegularFile(filePath, signal) {
  let handle = null;

  try {
    const openFlags =
      constants.O_RDONLY |
      (constants.O_NONBLOCK || 0) |
      (constants.O_NOFOLLOW || 0);
    handle = await open(filePath, openFlags);

    const stats = await handle.stat();
    if (!stats.isFile()) {
      throw new CodedError('NOT_REGULAR_FILE');
    }

    if (stats.size > MAX_TASKS_FILE_BYTES) {
      throw new CodedError('FILE_TOO_LARGE');
    }

    const chunks = [];
    let totalBytes = 0;
    const buffer = Buffer.allocUnsafe(READ_CHUNK_SIZE);

    while (true) {
      if (signal?.aborted) {
        throw new CodedError('ABORT_ERR');
      }

      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) {
        break;
      }

      totalBytes += bytesRead;
      if (totalBytes > MAX_TASKS_FILE_BYTES) {
        throw new CodedError('FILE_TOO_LARGE');
      }

      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
    }

    try {
      return UTF8_DECODER.decode(Buffer.concat(chunks, totalBytes));
    } catch {
      throw new CodedError('INVALID_ENCODING');
    }
  } finally {
    if (handle !== null) {
      try {
        await handle.close();
      } catch {
        // Ignore close errors.
      }
    }
  }
}

async function readTasks(filePath, signal) {
  const rawContent = await readBoundedRegularFile(filePath, signal);
  const normalizedContent = rawContent.replace(/^\uFEFF/, '');
  const parsed = JSON.parse(normalizedContent);

  if (!Array.isArray(parsed)) {
    throw new CodedError('INVALID_SCHEMA');
  }

  return parsed;
}

function formatTaskLabel(task, index) {
  if (
    Object.hasOwn(task, 'id') &&
    (typeof task.id === 'string' || typeof task.id === 'number')
  ) {
    const sanitizedId = sanitizeLogValue(task.id).trim();
    if (sanitizedId.length > 0) {
      return `id=${sanitizedId}`;
    }
  }

  return `index=${index}`;
}

function findFirstPendingAction(tasks) {
  for (let index = 0; index < tasks.length; index += 1) {
    const task = tasks[index];

    if (task === null || typeof task !== 'object' || Array.isArray(task)) {
      continue;
    }

    if (!Object.hasOwn(task, 'status') || task.status !== 'pending') {
      continue;
    }

    const rawAction = Object.hasOwn(task, 'action') ? task.action : undefined;
    const sanitizedAction =
      typeof rawAction === 'string' ? sanitizeLogValue(rawAction) : '';

    if (sanitizedAction.trim().length === 0) {
      const taskLabel = formatTaskLabel(task, index);
      safeLogError(
        `${formatTimestamp()} Error: pending task (${taskLabel}) has a missing or empty action; skipping.`
      );
      continue;
    }

    return sanitizedAction;
  }

  return null;
}

async function updateHeartbeat() {
  if (HEARTBEAT_FILE_PATH === null) {
    return;
  }

  try {
    await writeFile(HEARTBEAT_FILE_PATH, String(Date.now()), 'utf8');
  } catch {
    // Ignore heartbeat write errors so polling continues uninterrupted.
  }
}

async function runPollingCycle(filePath, signal) {
  try {
    const tasks = await readTasks(filePath, signal);
    if (signal?.aborted) {
      return;
    }

    const nextAction = findFirstPendingAction(tasks);
    const message = nextAction !== null ? nextAction : 'No pending tasks';

    safeLogOut(`${formatTimestamp()} ${message}`);
  } catch (error) {
    if (signal?.aborted || error?.code === 'ABORT_ERR') {
      return;
    }

    const errorCode = mapErrorCode(error);
    safeLogError(
      `${formatTimestamp()} Error reading ${TASKS_FILE_NAME}: ${errorCode}`
    );
  } finally {
    if (!signal?.aborted) {
      await updateHeartbeat();
    }
  }
}

function startWatcher() {
  let timer = null;
  let stopped = false;
  let activeController = null;

  const scheduleNextCycle = () => {
    if (stopped) {
      return;
    }

    timer = setTimeout(() => {
      timer = null;
      executeCycle();
    }, POLL_INTERVAL_MS);
  };

  const executeCycle = () => {
    if (stopped) {
      return;
    }

    activeController = new AbortController();
    const { signal } = activeController;

    runPollingCycle(TASKS_FILE_PATH, signal)
      .catch(() => {
        safeLogError(
          `${formatTimestamp()} Error reading ${TASKS_FILE_NAME}: READ_ERROR`
        );
      })
      .finally(() => {
        if (activeController?.signal === signal) {
          activeController = null;
        }
        scheduleNextCycle();
      });
  };

  const shutdown = () => {
    if (stopped) {
      return;
    }

    stopped = true;
    process.off('SIGINT', shutdown);
    process.off('SIGTERM', shutdown);

    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }

    if (activeController !== null) {
      activeController.abort();
      activeController = null;
    }

    process.exitCode = 0;

    const forceExitTimer = setTimeout(() => {
      process.exit(0);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExitTimer.unref();
  };

  process.on('unhandledRejection', () => {
    safeLogError(
      `${formatTimestamp()} Error reading ${TASKS_FILE_NAME}: UNHANDLED_REJECTION`
    );
  });

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  executeCycle();
}

startWatcher();
