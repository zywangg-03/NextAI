import { randomUUID } from "node:crypto";
import { config } from "../config/index.js";

export class SessionStore {
  constructor({ maxSessions = config.maxSessions, maxTurns = config.maxSessionTurns } = {}) {
    this.maxSessions = maxSessions;
    this.maxTurns = maxTurns;
    this.sessions = new Map();
  }

  create(documentId, requestedId) {
    const id = requestedId || randomUUID();
    const existing = this.sessions.get(id);

    if (existing && existing.documentId === documentId) {
      this.#touch(id, existing);
      return id;
    }

    this.sessions.set(id, {
      id,
      documentId,
      turns: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    this.#evictIfNeeded();
    return id;
  }

  getHistory(sessionId, documentId) {
    if (!sessionId) return [];
    const session = this.sessions.get(sessionId);
    if (!session || session.documentId !== documentId) return [];
    this.#touch(sessionId, session);
    return session.turns.map((turn) => ({ ...turn }));
  }

  addTurn(sessionId, documentId, turn) {
    const id = this.create(documentId, sessionId);
    const session = this.sessions.get(id);
    session.turns.push({
      question: turn.question,
      rewrittenQuestion: turn.rewrittenQuestion || turn.question,
      answer: turn.answer,
      createdAt: new Date().toISOString(),
    });
    session.turns = session.turns.slice(-this.maxTurns);
    session.updatedAt = new Date().toISOString();
    this.#touch(id, session);
    return id;
  }

  deleteForDocument(documentId) {
    for (const [id, session] of this.sessions) {
      if (session.documentId === documentId) this.sessions.delete(id);
    }
  }

  clear() {
    this.sessions.clear();
  }

  get size() {
    return this.sessions.size;
  }

  #touch(id, session) {
    session.updatedAt = new Date().toISOString();
    this.sessions.delete(id);
    this.sessions.set(id, session);
  }

  #evictIfNeeded() {
    while (this.sessions.size > this.maxSessions) {
      const oldestId = this.sessions.keys().next().value;
      this.sessions.delete(oldestId);
    }
  }
}

export const sessionStore = new SessionStore();
