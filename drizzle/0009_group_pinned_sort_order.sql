ALTER TABLE groups ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE groups ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE groups SET sort_order = id;
