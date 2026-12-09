CREATE TYPE "public"."conversion_status" AS ENUM('converted', 'pending');--> statement-breakpoint
CREATE TYPE "public"."expense_category" AS ENUM('food', 'transport', 'lodging', 'leisure', 'shopping', 'other');--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "expenses_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"user_id" integer NOT NULL,
	"original_amount" numeric(14, 2) NOT NULL,
	"original_currency" char(3) NOT NULL,
	"base_amount" numeric(14, 2),
	"exchange_rate" numeric(18, 8),
	"conversion_status" "conversion_status" NOT NULL,
	"category" "expense_category" NOT NULL,
	"description" text NOT NULL,
	"purchased_at" timestamp with time zone NOT NULL,
	"usage_start" date NOT NULL,
	"usage_end" date NOT NULL,
	"telegram_user_message_id" bigint NOT NULL,
	"item_index" smallint DEFAULT 0 NOT NULL,
	"telegram_bot_message_id" bigint,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expenses_usage_period_order" CHECK ("expenses"."usage_end" >= "expenses"."usage_start"),
	CONSTRAINT "expenses_conversion_fields" CHECK (("expenses"."conversion_status" = 'converted' and "expenses"."base_amount" is not null and "expenses"."exchange_rate" is not null)
        or ("expenses"."conversion_status" = 'pending' and "expenses"."base_amount" is null and "expenses"."exchange_rate" is null))
);
--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "expenses_message_item_unique" ON "expenses" USING btree ("telegram_user_message_id","item_index");