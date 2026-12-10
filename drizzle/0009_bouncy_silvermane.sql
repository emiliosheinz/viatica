ALTER TYPE "public"."pending_request_type" ADD VALUE 'confirm_delete';--> statement-breakpoint
ALTER TABLE "pending_requests" ADD COLUMN "payload" jsonb;