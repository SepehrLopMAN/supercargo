// Test helper: a throwaway SQLite database with every migration applied.
//
// Applying the real migration files (rather than pushing the schema) means the tests also
// cover the SQL that runs in production, including its foreign keys and unique indexes.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";

const MIGRATIONS_DIR = join(
  import.meta.dirname,
  "..",
  "..",
  "prisma",
  "migrations",
);

// Prisma's generated migrations are plain DDL, one statement per `;`. A hand-written migration
// with a `;` inside a string literal or a trigger body would need a real SQL splitter here.
function statements(sql: string): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

export interface TestDb {
  db: PrismaClient;
  close(): Promise<void>;
}

export async function createTestDb(): Promise<TestDb> {
  const dir = mkdtempSync(join(tmpdir(), "supercargo-test-"));
  const file = join(dir, "test.sqlite").replaceAll("\\", "/");
  // One connection: SQLite PRAGMAs in a migration (Prisma emits them when it rebuilds a table)
  // apply per connection, so every statement has to run on the same one.
  const db = new PrismaClient({
    datasourceUrl: `file:${file}?connection_limit=1`,
  });

  const migrations = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const migration of migrations) {
    const sql = readFileSync(
      join(MIGRATIONS_DIR, migration, "migration.sql"),
      "utf8",
    );
    for (const statement of statements(sql)) {
      await db.$executeRawUnsafe(statement);
    }
  }

  return {
    db,
    async close() {
      await db.$disconnect();
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    },
  };
}
