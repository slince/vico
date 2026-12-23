CREATE TABLE `mcp_servers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`transport` text NOT NULL,
	`owner_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_mcp_servers_name` ON `mcp_servers` (`name`);
--> statement-breakpoint
CREATE INDEX `idx_mcp_servers_owner` ON `mcp_servers` (`owner_id`);
