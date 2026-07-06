CREATE TABLE `account` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`currency` text NOT NULL,
	`status` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `account_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `balance_snapshot` (
	`id` varchar(36) NOT NULL,
	`account_id` varchar(36) NOT NULL,
	`balance_ciphertext` text NOT NULL,
	`currency` text NOT NULL,
	`as_of` text NOT NULL,
	`sync_run_id` varchar(36),
	CONSTRAINT `balance_snapshot_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `connection` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`provider` text NOT NULL,
	`display_name` text NOT NULL,
	`status` text NOT NULL,
	`credentials_ciphertext` text,
	`consent_scopes_json` varchar(2000) NOT NULL DEFAULT '[]',
	`created_at` text NOT NULL,
	`last_sync_at` text,
	CONSTRAINT `connection_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `instance_settings` (
	`id` varchar(36) NOT NULL,
	`instance_name` text NOT NULL,
	`session_idle_timeout_minutes` int NOT NULL DEFAULT 30,
	`password_policy_json` text NOT NULL,
	`provider_credentials_ciphertext` text,
	`bootstrapped_at` text,
	CONSTRAINT `instance_settings_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `invite` (
	`id` varchar(36) NOT NULL,
	`email` text NOT NULL,
	`token_hash` varchar(255) NOT NULL,
	`invited_by` varchar(36) NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`accepted_at` text,
	CONSTRAINT `invite_id` PRIMARY KEY(`id`),
	CONSTRAINT `invite_token_hash_unique` UNIQUE(`token_hash`)
);
--> statement-breakpoint
CREATE TABLE `provider_account_link` (
	`id` varchar(36) NOT NULL,
	`account_id` varchar(36) NOT NULL,
	`connection_id` varchar(36) NOT NULL,
	`provider_account_ref` varchar(255) NOT NULL,
	`masked_identifier` text,
	`first_seen_at` text NOT NULL,
	CONSTRAINT `provider_account_link_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `session` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`created_at` text NOT NULL,
	`last_active_at` text NOT NULL,
	`idle_expires_at` text NOT NULL,
	`device_label` text,
	`remember_me` boolean NOT NULL DEFAULT false,
	`revoked_at` text,
	CONSTRAINT `session_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `sync_run` (
	`id` varchar(36) NOT NULL,
	`connection_id` varchar(36) NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`status` text NOT NULL,
	`records_fetched` int NOT NULL DEFAULT 0,
	`error_message` text,
	CONSTRAINT `sync_run_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `transaction` (
	`id` varchar(36) NOT NULL,
	`account_id` varchar(36) NOT NULL,
	`provider_ref` varchar(255) NOT NULL,
	`posted_at` text NOT NULL,
	`merchant_ciphertext` text,
	`description_ciphertext` text,
	`amount_ciphertext` text NOT NULL,
	`currency` text NOT NULL,
	`category` text,
	`status` text NOT NULL,
	`raw_payload_ciphertext` text,
	`created_at` text NOT NULL,
	CONSTRAINT `transaction_id` PRIMARY KEY(`id`),
	CONSTRAINT `transaction_account_id_provider_ref_uq` UNIQUE(`account_id`,`provider_ref`)
);
--> statement-breakpoint
CREATE TABLE `user` (
	`id` varchar(36) NOT NULL,
	`name` text NOT NULL,
	`email` varchar(320) NOT NULL,
	`password_hash` text,
	`is_admin` boolean NOT NULL DEFAULT false,
	`is_active` boolean NOT NULL DEFAULT true,
	`dek_ciphertext` text NOT NULL,
	`dek_wrap_version` int NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `user_id` PRIMARY KEY(`id`),
	CONSTRAINT `user_email_unique` UNIQUE(`email`)
);
--> statement-breakpoint
ALTER TABLE `account` ADD CONSTRAINT `account_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `balance_snapshot` ADD CONSTRAINT `balance_snapshot_account_id_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `balance_snapshot` ADD CONSTRAINT `balance_snapshot_sync_run_id_sync_run_id_fk` FOREIGN KEY (`sync_run_id`) REFERENCES `sync_run`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `connection` ADD CONSTRAINT `connection_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invite` ADD CONSTRAINT `invite_invited_by_user_id_fk` FOREIGN KEY (`invited_by`) REFERENCES `user`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `provider_account_link` ADD CONSTRAINT `provider_account_link_account_id_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `provider_account_link` ADD CONSTRAINT `provider_account_link_connection_id_connection_id_fk` FOREIGN KEY (`connection_id`) REFERENCES `connection`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `session` ADD CONSTRAINT `session_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sync_run` ADD CONSTRAINT `sync_run_connection_id_connection_id_fk` FOREIGN KEY (`connection_id`) REFERENCES `connection`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `transaction` ADD CONSTRAINT `transaction_account_id_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `account_user_id_idx` ON `account` (`user_id`);--> statement-breakpoint
CREATE INDEX `balance_snapshot_account_id_idx` ON `balance_snapshot` (`account_id`);--> statement-breakpoint
CREATE INDEX `connection_user_id_idx` ON `connection` (`user_id`);--> statement-breakpoint
CREATE INDEX `pal_account_id_idx` ON `provider_account_link` (`account_id`);--> statement-breakpoint
CREATE INDEX `pal_connection_id_idx` ON `provider_account_link` (`connection_id`);--> statement-breakpoint
CREATE INDEX `session_user_id_idx` ON `session` (`user_id`);--> statement-breakpoint
CREATE INDEX `sync_run_connection_id_idx` ON `sync_run` (`connection_id`);--> statement-breakpoint
CREATE INDEX `transaction_account_id_idx` ON `transaction` (`account_id`);
