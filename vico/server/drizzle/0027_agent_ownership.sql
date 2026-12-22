ALTER TABLE `agents` ADD `owner_id` text;
--> statement-breakpoint
ALTER TABLE `agents` ADD `is_shared` integer DEFAULT 0 NOT NULL;
