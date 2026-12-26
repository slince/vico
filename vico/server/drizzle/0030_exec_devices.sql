CREATE TABLE `exec_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`owner_id` text NOT NULL,
	`last_env_id` text,
	`last_seen_at` integer,
	`created_at` integer NOT NULL,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_exec_devices_token` ON `exec_devices` (`token_hash`);
--> statement-breakpoint
CREATE INDEX `idx_exec_devices_owner` ON `exec_devices` (`owner_id`);
