CREATE TYPE "public"."pending_request_type" AS ENUM('currency', 'dates');--> statement-breakpoint
CREATE TABLE "pending_requests" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pending_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"user_id" integer NOT NULL,
	"type" "pending_request_type" NOT NULL,
	"original_message" text NOT NULL,
	"original_sent_at" timestamp with time zone NOT NULL,
	"telegram_bot_message_id" bigint NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_requests_telegram_bot_message_id_unique" UNIQUE("telegram_bot_message_id")
);
--> statement-breakpoint
ALTER TABLE "pending_requests" ADD CONSTRAINT "pending_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;