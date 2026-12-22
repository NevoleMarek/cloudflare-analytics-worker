import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

export const receipts = sqliteTable(
  "receipts",
  {
    app: text().notNull(),
    environment: text().notNull(),
    batchHash: text().notNull(),
    digest: text().notNull(),
    attempt: text().notNull(),
    expiresDay: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.app, table.environment, table.batchHash] }),
    index("expiry").on(table.expiresDay),
  ],
);

export const planTotals = sqliteTable(
  "planTotals",
  {
    app: text().notNull(),
    environment: text().notNull(),
    participationWeek: text().notNull(),
    platform: text().notNull(),
    appVersion: text().notNull(),
    planVersion: integer().notNull(),
    key: text().notNull(),
    count: integer().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.app,
        table.environment,
        table.participationWeek,
        table.platform,
        table.appVersion,
        table.planVersion,
        table.key,
      ],
    }),
  ],
);
