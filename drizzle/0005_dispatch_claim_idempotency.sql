ALTER TABLE tasks ADD COLUMN oc_dispatch_claim_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN oc_dispatch_claim_at INTEGER;
