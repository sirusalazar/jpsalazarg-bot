import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { Env } from '../../src/index';
import { UsageCounter } from '../../src/usage-counter';

export function createSqlStorage() {
  const db = new DatabaseSync(':memory:');
  const faults: { failOn?: RegExp } = {};

  const sql = {
    exec(query: string, ...bindings: SQLInputValue[]) {
      if (faults.failOn?.test(query)) throw new Error('SQL failure');
      const statement = db.prepare(query);
      let rows: Record<string, unknown>[] = [];
      let rowsWritten = 0;
      if (/^\s*select/i.test(query)) rows = statement.all(...bindings);
      else rowsWritten = Number(statement.run(...bindings).changes);
      return {
        toArray: () => rows,
        one: () => {
          if (rows.length !== 1) throw new Error('expected exactly one row');
          return rows[0];
        },
        rowsWritten,
      };
    },
  };

  function transactionSync<T>(closure: () => T): T {
    db.exec('BEGIN');
    try {
      const result = closure();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const rows = (table: string) => db.prepare(`SELECT * FROM ${table}`).all();

  return { db, faults, rows, storage: { sql, transactionSync } };
}

export function createCounter(env: Partial<Env> = {}) {
  const database = createSqlStorage();
  const ctx = { storage: database.storage } as unknown as DurableObjectState;
  return { ...database, counter: new UsageCounter(ctx, env as Env) };
}
