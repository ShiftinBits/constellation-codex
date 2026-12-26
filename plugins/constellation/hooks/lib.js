'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const PROJECT_FILE = 'constellation.json';
const GIT_ENTRY = '.git';
const STDIN_DEADLINE_MS = 1000;
const STATE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const KEY_FILE_VERSION = 1;
const KEY_FILE_MAX_BYTES = 4096;
const FILE_KEY = /^ak:[0-9a-f]{32}$/i;
/** What a host that does not expand variables passes on, as the MCP server recognizes it. */
const UNEXPANDED_PLACEHOLDER = /^\s*(?:\$\{[^}]*\}|\$?CONSTELLATION_ACCESS_KEY)\s*$/;

function readStdin(deadlineMs) {
  return new Promise((resolve) => {
    let data = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.removeAllListeners('data');
      process.stdin.removeAllListeners('end');
      process.stdin.removeAllListeners('error');
      process.stdin.pause();
      resolve(data);
    };
    const timer = setTimeout(finish, deadlineMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
  });
}

/** Parsed stdin JSON, or {} when stdin is empty, invalid, or does not close in time. */
async function readInput() {
  try {
    const text = await readStdin(STDIN_DEADLINE_MS);
    const parsed = JSON.parse(text || '{}');
    return parsed !== null && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * True when the private key file written by `constellation auth` holds a key the
 * MCP server would accept. Only the answer leaves this function, never the key
 * or the reason for a refusal.
 */
function hasKeyFile() {
  let fd;
  try {
    const home = os.homedir();
    // A relative home would resolve against the project's directory.
    if (!path.isAbsolute(home)) return false;
    const file = path.join(home, '.constellation', 'credentials.json');

    // lstat covers platforms without O_NOFOLLOW; the open file is checked again below.
    if (!fs.lstatSync(file).isFile()) return false;
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
    fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const stats = fs.fstatSync(fd);
    if (!stats.isFile()) return false;
    // Windows relies on the user profile's default permissions.
    if (process.platform !== 'win32' && (stats.uid !== process.getuid() || (stats.mode & 0o077) !== 0)) return false;

    // One byte over the limit shows that the file is too large.
    const buffer = Buffer.alloc(KEY_FILE_MAX_BYTES + 1);
    const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (length > KEY_FILE_MAX_BYTES) return false;

    const { version, accessKey } = JSON.parse(buffer.toString('utf8', 0, length));
    return version === KEY_FILE_VERSION && typeof accessKey === 'string' && FILE_KEY.test(accessKey);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * True when there is an access key to use. A CONSTELLATION_ACCESS_KEY that is
 * set always decides, even when it is invalid; the key file counts only when
 * the variable is missing, empty or an unexpanded placeholder.
 */
function isConfigured(env = process.env) {
  const key = env.CONSTELLATION_ACCESS_KEY;
  return key && !UNEXPANDED_PLACEHOLDER.test(key) ? key.startsWith('ak:') : hasKeyFile();
}

/** Resolves `target` against `cwd` into an absolute, forward-slash path with no `.` or `..` segments. */
function absolute(target, cwd) {
  const full = target.replace(/\\/g, '/');
  const joined = /^([A-Za-z]:)?\//.test(full) ? full : `${cwd.replace(/\\/g, '/')}/${full}`;
  const rootMatch = /^([A-Za-z]:)?\//.exec(joined);
  const root = rootMatch ? rootMatch[0] : '/';
  const segments = [];
  for (const segment of joined.slice(root.length).split('/')) {
    if (segment === '..') segments.pop();
    else if (segment !== '' && segment !== '.') segments.push(segment);
  }
  return root + segments.join('/');
}

function findUp(start, name) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, name))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** The nearest directory at or above `cwd` holding a constellation.json, or null. */
function projectRoot(cwd) {
  if (typeof cwd !== 'string' || cwd === '') return null;
  return findUp(cwd, PROJECT_FILE);
}

/** True when a directory directly under `cwd` holds a constellation.json, as in a workspace of indexed projects. */
function hasIndexedChild(cwd) {
  try {
    return fs
      .readdirSync(cwd, { withFileTypes: true })
      .some((entry) => entry.isDirectory() && fs.existsSync(path.join(cwd, entry.name, PROJECT_FILE)));
  } catch {
    return false;
  }
}

/** The nearest directory at or above `cwd` holding a .git entry (directory or file), or null. */
function gitRoot(cwd) {
  if (typeof cwd !== 'string' || cwd === '') return null;
  return findUp(cwd, GIT_ENTRY);
}

function contextOutput(hookEventName, text) {
  return { hookSpecificOutput: { hookEventName, additionalContext: text } };
}

/** Writes `output` as JSON to stdout unless it is null. */
function emit(output) {
  if (output === null || output === undefined) return;
  process.stdout.write(JSON.stringify(output));
}

function sessionsDir() {
  const base = process.env.PLUGIN_DATA || path.join(os.tmpdir(), 'constellation-codex');
  return path.join(base, 'sessions');
}

function sanitizeSessionId(sessionId) {
  return typeof sessionId === 'string' ? sessionId.replace(/[^A-Za-z0-9_-]/g, '') : '';
}

/** The saved state for a session, or {} on any error. */
function loadState(sessionId) {
  try {
    const id = sanitizeSessionId(sessionId);
    if (!id) return {};
    const parsed = JSON.parse(fs.readFileSync(path.join(sessionsDir(), `${id}.json`), 'utf8'));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The entries of `next` that differ from `prev`, compared at the top level and one level down. */
function changes(prev, next) {
  const patch = {};
  for (const [key, value] of Object.entries(next)) {
    if (value === prev[key]) continue;
    if (isRecord(value) && isRecord(prev[key])) {
      const sub = {};
      for (const [subKey, subValue] of Object.entries(value)) {
        if (subValue !== prev[key][subKey]) sub[subKey] = subValue;
      }
      patch[key] = sub;
    } else {
      patch[key] = value;
    }
  }
  return patch;
}

/**
 * Atomically saves session state; never throws. Hooks for one session run as
 * separate processes that can overlap, so only what changed between `prev`
 * (the state the caller loaded) and `next` is merged into the state on disk
 * re-read just before writing.
 */
function saveState(sessionId, next, prev = {}) {
  try {
    const id = sanitizeSessionId(sessionId);
    if (!id) return;
    const dir = sessionsDir();
    fs.mkdirSync(dir, { recursive: true });
    // ponytail: re-read then rename leaves a tiny window for a lost update; add a lock file if that ever shows up.
    const merged = loadState(id);
    for (const [key, value] of Object.entries(changes(prev, next))) {
      merged[key] = isRecord(value) && isRecord(merged[key]) ? { ...merged[key], ...value } : value;
    }
    const tmp = path.join(dir, `.${id}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(merged));
    fs.renameSync(tmp, path.join(dir, `${id}.json`));
  } catch {
    // State is best effort.
  }
}

/** Deletes session state files, and temp files left by an interrupted save, older than seven days; never throws. */
function pruneStates() {
  try {
    const dir = sessionsDir();
    const cutoff = Date.now() - STATE_MAX_AGE_MS;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json') && !name.endsWith('.tmp')) continue;
      try {
        const file = path.join(dir, name);
        if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
      } catch {
        // Skip files that cannot be inspected.
      }
    }
  } catch {
    // Nothing to prune.
  }
}

module.exports = {
  absolute,
  contextOutput,
  emit,
  gitRoot,
  hasIndexedChild,
  isConfigured,
  loadState,
  projectRoot,
  pruneStates,
  readInput,
  saveState,
};
