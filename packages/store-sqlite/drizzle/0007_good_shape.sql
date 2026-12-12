DROP INDEX `pending_uploads_channel_version_unique`;--> statement-breakpoint
CREATE INDEX `pending_uploads_channel_version_idx` ON `pending_uploads` (`channel_id`,`version`);--> statement-breakpoint
CREATE UNIQUE INDEX `artifacts_version_filename_unique` ON `artifacts` (`version_id`,`filename`);