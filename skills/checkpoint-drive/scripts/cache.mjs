// Optional offline storage. The caller supplies a private local directory, never a path from a Sheet.
import { createHash } from "node:crypto";
import { closeSync, constants, lstatSync, mkdirSync, openSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deflateSync, inflateSync } from "node:zlib";

const digest = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const text = (s) => typeof s === "string" && s.trim() !== "";
const cells = (row) => Array.isArray(row) && row.every((v) => typeof v === "string");
const object = (o) => o && typeof o === "object" && !Array.isArray(o);

// Only a configured capacity limit can be handled as a successful, uncached
// receipt. A damaged database or a failed transaction must still be reported.
class CacheBudgetError extends Error {}

function validate(state) {
  // Never serialize host configuration, tokens or the connector itself.
  if (
    !object(state) ||
    Object.keys(state).some((k) => !["version", "tables", "pending"].includes(k)) ||
    !(state.version === null || text(state.version)) ||
    !object(state.tables) ||
    !Object.values(state.tables).every((rows) => Array.isArray(rows) && rows.every(cells)) ||
    !Array.isArray(state.pending) ||
    !state.pending.every(
      (op) =>
        object(op) &&
        Object.keys(op).every((k) => ["tab", "cells", "base"].includes(k)) &&
        text(op.tab) &&
        cells(op.cells) &&
        (op.base === undefined || cells(op.base)),
    )
  )
    throw new Error("Expected a Drive version, literal tables and queued memory rows.");
}

function privateDatabase(path, readOnly = false) {
  if (!readOnly) {
    // Closing an unrelated descriptor for the same inode can drop POSIX locks.
    try {
      closeSync(openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600));
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
  }
  const info = lstatSync(path, { throwIfNoEntry: !readOnly });
  if (!info) return;
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077))
  )
    throw new Error("Use a private local cache file.");
  return new DatabaseSync(path, { readOnly });
}

/** A process crash releases SQLite's filesystem lock, with no stale timeout or PID reuse. */
function lease(root, key) {
  const lock = privateDatabase(join(root, key + ".lock"));
  try {
    lock.exec("BEGIN IMMEDIATE");
    return lock;
  } catch (e) {
    lock.close();
    if (e.errcode !== 5) throw e;
    return null;
  }
}

function location({ directory, account, fileId, maxBytes = 128 * 1024 * 1024 }, readOnly) {
  if (![directory, account, fileId].every(text) || !Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new Error(
      "Provide a private directory, account, Drive file ID and positive byte budget.",
    );
  const root = resolve(directory);
  if (!readOnly) mkdirSync(root, { recursive: true, mode: 0o700 });
  const info = lstatSync(root, { throwIfNoEntry: !readOnly });
  if (!info) return;
  if (
    !info.isDirectory() ||
    (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077))
  )
    throw new Error("Use a dedicated private cache directory (owner only).");
  return {
    root,
    key: digest("project", account, fileId),
    path: join(root, digest("account", account) + ".sqlite"),
    maxBytes,
  };
}

function metadata(db, key) {
  const row = db.prepare("SELECT version,pending FROM entries WHERE id=?").get(key);
  if (row) return { ...row };
  if (db.prepare("SELECT 1 FROM uncached_receipts WHERE id=?").get(key))
    return { version: null, pending: 0, cacheUnavailable: true };
}

function snapshot(db, key, current) {
  const row = db.prepare("SELECT body FROM snapshots WHERE id=?").get(key);
  if (!row) throw new Error("Incomplete local snapshot. Preserve pending edits before recovery.");
  let decoded;
  try {
    decoded = JSON.parse(inflateSync(row.body).toString("utf8"));
  } catch {
    throw new Error("Unreadable project cache. Preserve pending edits before recovery.");
  }
  const [identity, state] = decoded;
  validate(state);
  if (
    identity !== key ||
    state.version !== current.version ||
    state.pending.length !== current.pending
  )
    throw new Error("Mismatched project cache. Preserve pending edits before recovery.");
  return state;
}

// A single read transaction sees consistent metadata and contents without
// creating a lease, initializing storage or moving the project up the LRU.
export function peekCache(options) {
  const target = location(options, true);
  if (!target) return;
  const db = privateDatabase(target.path, true);
  if (!db) return;
  try {
    db.exec("BEGIN");
    const current = metadata(db, target.key);
    if (!current) return;
    if (current.cacheUnavailable) return { cacheUnavailable: true };
    return snapshot(db, target.key, current);
  } finally {
    db.close();
  }
}

export function openCache(options) {
  const { root, key, path, maxBytes } = location(options, false);
  const lock = lease(root, key);
  if (!lock) throw new Error("This project cache is busy. Retry after the active agent closes it.");
  let db;
  try {
    db = privateDatabase(path);
    db.exec(`
      PRAGMA busy_timeout=3000;
      PRAGMA auto_vacuum=FULL;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS entries (
        id TEXT PRIMARY KEY, version TEXT, pending INTEGER NOT NULL, bytes INTEGER NOT NULL, touched INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS snapshots (
        id TEXT PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE, body BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS uncached_receipts (id TEXT PRIMARY KEY);
    `);
  } catch (e) {
    db?.close();
    lock.close();
    throw e;
  }
  const next = "(SELECT COALESCE(MAX(touched),0)+1 FROM entries)";
  const status = () => metadata(db, key);
  function read() {
    const current = status();
    if (!current || current.cacheUnavailable) return;
    const state = snapshot(db, key, current);
    db.prepare("UPDATE entries SET touched=" + next + " WHERE id=?").run(key);
    return state;
  }
  function write(state) {
    validate(state);
    const pending = state.pending.length;
    const json = JSON.stringify(state);
    const bytes = Buffer.byteLength(json);
    // The limit applies to replaceable snapshots only. An outbox is never expendable.
    if (!pending && bytes > maxBytes)
      throw new CacheBudgetError(
        "Clean snapshot exceeds the local byte budget. Increase maxBytes to cache it.",
      );
    const body = deflateSync("[" + JSON.stringify(key) + "," + json + "]", { level: 1 });
    db.exec("BEGIN IMMEDIATE");
    const held = [];
    try {
      if (!pending) {
        let total =
          bytes +
          db
            .prepare("SELECT COALESCE(SUM(bytes),0) AS size FROM entries WHERE pending=0 AND id<>?")
            .get(key).size;
        if (total > maxBytes) {
          const candidates = db
            .prepare("SELECT id,bytes FROM entries WHERE pending=0 AND id<>? ORDER BY touched")
            .all(key);
          for (const candidate of candidates) {
            const other = lease(root, candidate.id);
            if (!other) continue;
            held.push(other);
            db.prepare("DELETE FROM entries WHERE id=?").run(candidate.id);
            total -= candidate.bytes;
            if (total <= maxBytes) break;
          }
          if (total > maxBytes)
            throw new CacheBudgetError(
              "Local cache budget held by active projects. Retry later or increase maxBytes.",
            );
        }
      }
      db.prepare("INSERT OR REPLACE INTO entries VALUES (?,?,?,?," + next + ")").run(
        key,
        state.version,
        pending,
        bytes,
      );
      db.prepare("INSERT INTO snapshots VALUES (?,?)").run(key, body);
      db.prepare("DELETE FROM uncached_receipts WHERE id=?").run(key);
      db.exec("COMMIT");
      return { pending, bytes, evicted: held.length };
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    } finally {
      for (const other of held) other.close();
    }
  }
  // The sync layer calls this only after a complete readback matched every
  // queued literal row, or when refreshing an existing receipt. The project
  // lease is held across readback, write and any fallback transaction.
  function recordVerified(state) {
    if (state?.pending?.length) throw new Error("Cannot acknowledge unverified local edits.");
    try {
      write(state);
      return { cached: true };
    } catch (error) {
      if (!(error instanceof CacheBudgetError)) throw error;
      const previous = status();
      if (previous?.cacheUnavailable) return { cached: false };
      if (!previous?.pending) throw error;
      // A crash leaves either a retryable outbox or a durable receipt.
      // Removing the old blob prevents stale reads and duplicate replay.
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("DELETE FROM entries WHERE id=?").run(key);
        db.prepare("INSERT INTO uncached_receipts VALUES (?)").run(key);
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return { cached: false };
    }
  }
  let closed = false;
  return {
    // A history move may succeed even if its response is lost. Invalidate
    // the replaceable snapshot before sending that batch, never the outbox.
    invalidateClean() {
      if (status()?.pending) throw new Error("Cannot invalidate pending changes.");
      db.prepare("DELETE FROM entries WHERE id=? AND pending=0").run(key);
    },
    read,
    write,
    recordVerified,
    status,
    close() {
      if (closed) return;
      closed = true;
      try {
        db.close();
      } finally {
        lock.close();
      }
    },
  };
}
