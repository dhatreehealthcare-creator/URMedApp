import test from "node:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^\.\.?\//.test(specifier) && !/\.(ts|mjs|js|json)$/.test(specifier) && context.parentURL?.startsWith("file:")) {
      const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), `${specifier}.ts`);
      if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { FIXTURE, runStockAlertsScenario } = await import("./helpers/stock-alerts-scenario.mjs");

test("stock alerts on the real SQLite (D1) schema", async (t) => {
  const sqlite = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  for (const file of readdirSync("drizzle").filter((name) => name.endsWith(".sql")).sort()) sqlite.exec(readFileSync(`drizzle/${file}`, "utf8"));
  sqlite.exec("PRAGMA foreign_keys = OFF");
  // Triggers on the tables under test stay on; the rest would reject hand-written history.
  for (const row of sqlite.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger'").all()) {
    if (!["notifications", "notification_preferences"].includes(row.tbl_name)) sqlite.exec(`DROP TRIGGER "${row.name}"`);
  }
  sqlite.exec("DELETE FROM notifications; DELETE FROM notification_preferences");
  for (const [table, rows] of FIXTURE) {
    const columns = sqlite.prepare(`PRAGMA table_info(${table})`).all();
    const required = columns.filter((c) => c.notnull && c.dflt_value === null && !c.pk);
    sqlite.exec(`DELETE FROM ${table}`);
    sqlite.exec("PRAGMA ignore_check_constraints = ON");
    for (const row of rows) {
      const full = Object.fromEntries(required.map((c) => [c.name, /INT|REAL|NUM/i.test(c.type) ? 0 : `x${table}${row.id}`]));
      Object.assign(full, row);
      const names = Object.keys(full).filter((name) => columns.some((c) => c.name === name));
      sqlite.prepare(`INSERT INTO ${table} (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`)
        .run(...names.map((name) => (typeof full[name] === "boolean" ? Number(full[name]) : full[name])));
    }
    sqlite.exec("PRAGMA ignore_check_constraints = OFF");
  }

  const run = (sql, binds) => {
    const statement = sqlite.prepare(sql);
    if (/^\s*(SELECT|WITH)\b/i.test(sql)) return { success: true, results: statement.all(...binds), meta: { changes: 0 } };
    const result = statement.run(...binds);
    return { success: true, results: [], meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
  };
  const d1 = {
    prepare(sql) {
      const bound = (binds) => ({
        bind: (...values) => bound(values),
        all: async () => ({ results: sqlite.prepare(sql).all(...binds) }),
        first: async () => sqlite.prepare(sql).get(...binds) ?? null,
        run: async () => run(sql, binds),
        execute: () => run(sql, binds),
      });
      return bound([]);
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.execute());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  await runStockAlertsScenario(t, d1, async (sql) => run(sql, []).results);
  sqlite.close();
});
