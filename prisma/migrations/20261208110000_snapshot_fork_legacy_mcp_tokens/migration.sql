-- Only snapshot old fork keys before the unchanged upstream backfill. If a
-- database is already on an upstream schema, leave its explicitly assigned
-- scopes alone. This marker spans migrations and is dropped in the follow-up.
CREATE TABLE "_GymCoachForkLegacyMcpToken" ("id" TEXT PRIMARY KEY);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'McpAccessToken' AND column_name = 'scopes'
  ) THEN
    INSERT INTO "_GymCoachForkLegacyMcpToken" ("id")
      SELECT "id" FROM "McpAccessToken" WHERE "canWrite" = true;
  END IF;
END $$;
