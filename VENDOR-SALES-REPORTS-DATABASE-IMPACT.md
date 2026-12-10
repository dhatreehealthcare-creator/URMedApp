# Screen 10 – Database impact
No schema change, no migration, no new database. Read-only queries, except one `audit_events` row per export.
Not measured: query time on large histories. The overview runs several aggregate queries over the pharmacy's sales; if it becomes slow, indexes on sale dates would be the first step.
