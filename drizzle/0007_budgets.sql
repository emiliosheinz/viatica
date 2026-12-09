CREATE TABLE "budgets" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "budgets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"monthly_amount" numeric(14, 2) NOT NULL,
	"base_currency" char(3) DEFAULT 'BRL' NOT NULL,
	"effective_from" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" integer,
	"telegram_user_message_id" bigint NOT NULL,
	CONSTRAINT "budgets_telegram_user_message_id_unique" UNIQUE("telegram_user_message_id"),
	CONSTRAINT "budgets_amount_positive" CHECK ("budgets"."monthly_amount" > 0),
	CONSTRAINT "budgets_effective_from_month_start" CHECK (extract(day from "budgets"."effective_from") = 1)
);
--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;