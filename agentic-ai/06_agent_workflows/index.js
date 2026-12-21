import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const POLL_INTERVAL_MS = 5000;
const TASKS_FILE_PATH = path.resolve(process.cwd(), 'tasks.json');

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

async function readTasks(filePath) {
  const rawContent = await readFile(filePath, 'utf8');
  const parsed = JSON.parse(rawContent);

  if (!Array.isArray(parsed)) {
    throw new Error('tasks.json must contain a JSON array');
  }

  return parsed;
}

function findFirstPendingAction(tasks) {
  for (let index = 0; index < tasks.length; index += 1) {
    const task = tasks[index];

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
      continue;
    }

    return task.action;
  }

  return null;
}

async function runPollingCycle(filePath) {
  try {
    const tasks = await readTasks(filePath);
    const nextAction = findFirstPendingAction(tasks);
    const message = nextAction !== null ? nextAction : 'No pending tasks';

    console.log(`${formatTimestamp()} ${message}`);
  } catch (error) {
    const details = error instanceof Error ? error.message : String(error);
    console.error(`${formatTimestamp()} Error reading ${filePath}: ${details}`);
  }
}

function startWatcher() {
  let timer = null;
  let stopped = false;

  const scheduleNextCycle = () => {
    if (stopped) {
      return;
    }

    timer = setTimeout(async () => {
      await runPollingCycle(TASKS_FILE_PATH);
      scheduleNextCycle();
    }, POLL_INTERVAL_MS);
  };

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

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  (async () => {
    await runPollingCycle(TASKS_FILE_PATH);
    scheduleNextCycle();
  })();
}

startWatcher();
