-- The fork's old write flag never let clients change profile bodyweight via
-- MCP. Keep program/equipment writes, and require separate explicit grants
-- for profile writes, append-only logging and historical edits. Never widen
-- old keys on account of installing the combined app.
UPDATE "McpAccessToken" AS token
SET "scopes" = array_remove(token."scopes", 'profile:write')
FROM "_GymCoachForkLegacyMcpToken" AS legacy
WHERE token."id" = legacy."id" AND 'profile:write' = ANY(token."scopes");

-- Old fork binaries understand a broader write flag than the new scopes.
-- Do not allow a scoped key to gain edit rights on rollback.
UPDATE "McpAccessToken" SET "canWrite" = false WHERE "canWrite" = true;

DROP TABLE "_GymCoachForkLegacyMcpToken";
