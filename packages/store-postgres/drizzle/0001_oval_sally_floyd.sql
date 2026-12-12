DROP INDEX "pending_uploads_channel_version_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "artifacts_version_filename_unique" ON "artifacts" USING btree ("version_id","filename");--> statement-breakpoint
CREATE INDEX "pending_uploads_channel_version_idx" ON "pending_uploads" USING btree ("channel_id","version");