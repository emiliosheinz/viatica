CREATE TABLE "budget_alerts" (
	"month" date PRIMARY KEY NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
