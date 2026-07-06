ALTER TABLE "instance_settings" ADD COLUMN "dek_ciphertext" text;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "dek_wrap_version" integer;
