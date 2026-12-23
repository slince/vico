CREATE TABLE `agent_mcp_servers` (
	`agent_id` text NOT NULL,
	`server_id` text NOT NULL,
	PRIMARY KEY(`agent_id`, `server_id`),
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`server_id`) REFERENCES `mcp_servers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
