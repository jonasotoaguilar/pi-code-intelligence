import type { SQLOutputValue } from "node:sqlite";

/** A row as returned by `node:sqlite`; every column may be absent. */
export type Row = Record<string, SQLOutputValue | undefined>;

/**
 * Column readers for stored rows. They throw on a column this code wrote itself,
 * because a missing column means the schema and the code disagree: a bug, not a
 * state a caller can handle.
 */
export function text(row: Row, column: string): string {
  const value = row[column];
  if (typeof value !== "string") {
    throw new TypeError(`column "${column}" is not text: ${typeof value}`);
  }
  return value;
}

export function optionalText(row: Row, column: string): string | undefined {
  const value = row[column];
  if (value === null || value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new TypeError(`column "${column}" is not text: ${typeof value}`);
  }
  return value;
}

export function integer(row: Row, column: string): number {
  const value = row[column];
  if (typeof value !== "number" && typeof value !== "bigint") {
    throw new TypeError(`column "${column}" is not an integer: ${typeof value}`);
  }
  return Number(value);
}

export function optionalInteger(row: Row, column: string): number | undefined {
  const value = row[column];
  if (value === null || value === undefined) {
    return undefined;
  }
  return integer(row, column);
}

/** SQLite stores booleans as 0/1; anything else is a corrupted row. */
export function flag(row: Row, column: string): boolean {
  const value = integer(row, column);
  if (value !== 0 && value !== 1) {
    throw new TypeError(`column "${column}" is not a 0/1 flag: ${value}`);
  }
  return value === 1;
}
