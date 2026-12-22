CREATE TABLE `roles` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`permissions` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `user_roles` (
	`user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
	`role_id` text NOT NULL REFERENCES `roles`(`id`) ON DELETE CASCADE,
	PRIMARY KEY (`user_id`, `role_id`)
);
