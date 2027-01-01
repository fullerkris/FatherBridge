import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { BridgeError, checkScope, home, owner, requireBot } from './config.js';

const transitions = {
  claim:       { by: 'assignedTo', from: ['queued'], to: 'running' },
  progress:    { by: 'assignedTo', from: ['running'], to: 'running' },
  needs_input: { by: 'assignedTo', from: ['running'], to: 'needs_input' },
  complete:    { by: 'assignedTo', from: ['running'], to: 'completed' },
  fail:        { by: 'assignedTo', from: ['running'], to: 'failed' },
  answer:      { by: 'startedBy', from: ['needs_input'], to: 'queued' },
  cancel:      { by: 'startedBy', from: ['queued', 'running', 'needs_input'], to: 'cancelled' },
};

// Each thread has exactly two participants: OpenCode and one named connector.
export class Board {
  constructor(directory = home) {
    this.directory = directory;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, 'board.sqlite');
    this.db = new DatabaseSync(path, { timeout: 5000 });
    chmodSync(path, 0o600);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS threads (
        threadId TEXT PRIMARY KEY, bot TEXT NOT NULL, startedBy TEXT NOT NULL,
        assignedTo TEXT, requestId TEXT, testJson TEXT, status TEXT NOT NULL,
        turn INTEGER NOT NULL, createdAt TEXT NOT NULL,
        UNIQUE (startedBy, requestId)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS posts (
        postId INTEGER PRIMARY KEY AUTOINCREMENT, threadId TEXT NOT NULL REFERENCES threads(threadId),
        author TEXT NOT NULL, kind TEXT NOT NULL, turn INTEGER NOT NULL,
        message TEXT NOT NULL, createdAt TEXT NOT NULL, readAt TEXT, webhook TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS thread_posts ON posts(threadId, postId);
    `);
  }

  close() {
    this.db.close();
  }

  // Serialize claims, state changes and their associated posts across MCP processes.
  // No network I/O or asynchronous callbacks while holding the SQLite write lock.
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  thread(actor, threadId) {
    const row = this.db.prepare('SELECT * FROM threads WHERE threadId = ?').get(threadId);
    if (!row || (actor !== owner && actor !== row.bot)) throw new BridgeError('Thread not found.');
    const { testJson, ...thread } = row;
    return { ...thread, test: JSON.parse(testJson) };
  }

  append(actor, thread, kind, message) {
    const { threadId, bot, status, turn } = thread;
    const { lastInsertRowid: postId } = this.db.prepare(`
      INSERT INTO posts (threadId, author, kind, turn, message, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(threadId, actor, kind, turn, message, new Date().toISOString());
    return { threadId, postId, to: actor === owner ? bot : owner, kind, turn, status };
  }

  start(actor, { to, requestId = null, message, test = null }) {
    if ((actor === owner) === (to === owner)) {
      throw new BridgeError('Address a message or task between OpenCode and one bot.');
    }
    const bot = requireBot(actor === owner ? to : actor, this.directory);
    if (test && to === owner) throw new BridgeError('Browser tests must be assigned to a bot.');
    checkScope(bot, test);
    return this.transaction(() => {
      if (requestId) {
        const existing = this.db.prepare(`
          SELECT t.*, p.message, p.postId FROM threads t JOIN posts p USING (threadId)
          WHERE startedBy = ? AND requestId = ? ORDER BY postId LIMIT 1
        `).get(actor, requestId);
        if (existing) {
          if (existing.assignedTo !== to || existing.message !== message ||
              !isDeepStrictEqual(JSON.parse(existing.testJson), test)) {
            throw new BridgeError('This requestId already identifies a different task.');
          }
          const { threadId, postId, turn, status } = existing;
          return { threadId, postId, to, turn, status, duplicate: true };
        }
      }
      const threadId = randomUUID();
      this.db.prepare(`
        INSERT INTO threads (threadId, bot, startedBy, assignedTo, requestId, testJson, status, turn, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(threadId, bot.name, actor, requestId ? to : null, requestId, JSON.stringify(test),
        requestId ? 'queued' : 'chat', requestId ? 1 : 0, new Date().toISOString());
      return this.append(actor, this.thread(actor, threadId), requestId ? 'assign' : 'message', message);
    });
  }

  reply(actor, { threadId, message }) {
    return this.transaction(() => this.append(actor, this.thread(actor, threadId), 'message', message));
  }

  change(actor, { threadId, turn, action, message }) {
    return this.transaction(() => {
      const thread = this.thread(actor, threadId);
      const rule = transitions[action];
      if (thread.turn !== turn || thread[rule.by] !== actor || !rule.from.includes(thread.status)) {
        throw new BridgeError(`Cannot ${action} this task. Read the thread; do not repeat work.`);
      }
      if (thread.test && (action === 'claim' || action === 'answer')) {
        checkScope(requireBot(thread.bot, this.directory), thread.test);
      }
      if (action === 'answer') thread.turn++;
      thread.status = rule.to;
      this.db.prepare('UPDATE threads SET status = ?, turn = ? WHERE threadId = ?')
        .run(thread.status, thread.turn, threadId);
      return this.append(actor, thread, action, message);
    });
  }

  inbox(actor, { includeRead = false, beforePostId = Number.MAX_SAFE_INTEGER }) {
    const rows = this.db.prepare(`
      WITH activity AS (
        SELECT threadId, MAX(postId) AS latest,
          SUM(CASE WHEN readAt IS NULL AND author != ? THEN 1 ELSE 0 END) AS unread
        FROM posts GROUP BY threadId
      )
      SELECT t.threadId, t.bot, t.startedBy, t.assignedTo, t.status, t.turn, a.unread,
        p.postId, p.author, p.kind, p.createdAt, substr(p.message, 1, 240) AS preview
      FROM threads t JOIN activity a ON t.threadId = a.threadId JOIN posts p ON p.postId = a.latest
      WHERE (t.bot = ? OR ? = 1) AND p.postId < ? AND
        (? = 1 OR a.unread > 0 OR (assignedTo = ? AND status IN ('queued', 'running'))
          OR (startedBy = ? AND status = 'needs_input'))
      ORDER BY p.postId DESC LIMIT 21
    `).all(actor, actor, Number(actor === owner), beforePostId, Number(includeRead), actor, actor);
    return { agent: actor, threads: rows.slice(0, 20), nextBeforePostId: rows.length > 20 ? rows[19].postId : null };
  }

  hasNewPosts(threadId, afterPostId) {
    return Boolean(this.db.prepare('SELECT 1 FROM posts WHERE threadId = ? AND postId > ? LIMIT 1')
      .get(threadId, afterPostId));
  }

  read(actor, threadId, afterPostId) {
    return this.transaction(() => {
      const thread = this.thread(actor, threadId);
      const rows = this.db.prepare(`
        SELECT postId, author, kind, turn, message, createdAt, readAt, webhook
        FROM posts WHERE threadId = ? AND postId > ? ORDER BY postId LIMIT 21
      `).all(threadId, afterPostId);
      const posts = rows.slice(0, 20);
      const lastPostId = posts.at(-1)?.postId ?? afterPostId;
      const now = new Date().toISOString();
      this.db.prepare(`
        UPDATE posts SET readAt = ? WHERE threadId = ? AND postId > ? AND postId <= ?
          AND author != ? AND readAt IS NULL
      `).run(now, threadId, afterPostId, lastPostId, actor);
      for (const post of posts) {
        if (post.author !== actor) post.readAt ??= now;
      }
      return { ...thread, posts, lastPostId, hasMore: rows.length > 20 };
    });
  }
}
