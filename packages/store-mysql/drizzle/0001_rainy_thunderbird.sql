CREATE INDEX `pending_uploads_channel_version_idx` ON `pending_uploads` (`channel_id`,`version`);--> statement-breakpoint
ALTER TABLE `pending_uploads` DROP INDEX `pending_uploads_channel_version_unique`;--> statement-breakpoint
ALTER TABLE `artifacts` ADD CONSTRAINT `artifacts_version_filename_unique` UNIQUE(`version_id`,`filename`);