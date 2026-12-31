ALTER TABLE roles ADD COLUMN avatar_kind TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE roles SET avatar_kind = CASE ((SELECT COUNT(*) FROM roles r2 WHERE r2.id <= roles.id) - 1) % 4
  WHEN 0 THEN 'kangaroo'
  WHEN 1 THEN 'cow'
  WHEN 2 THEN 'hippo'
  ELSE 'frog'
END;
