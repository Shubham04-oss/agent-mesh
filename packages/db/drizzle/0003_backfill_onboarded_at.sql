-- Personal agents that existed before onboarding (0002) count as onboarded,
-- so their owners are not sent through /welcome and their names are kept.
UPDATE "agents" SET "onboarded_at" = "created_at" WHERE "kind" = 'personal' AND "onboarded_at" IS NULL;
