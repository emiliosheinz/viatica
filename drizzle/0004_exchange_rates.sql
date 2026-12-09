CREATE TABLE "exchange_rates" (
	"date" date NOT NULL,
	"currency" char(3) NOT NULL,
	"rate_to_brl" numeric(18, 8) NOT NULL,
	"source" text DEFAULT 'frankfurter' NOT NULL,
	CONSTRAINT "exchange_rates_date_currency_pk" PRIMARY KEY("date","currency")
);
