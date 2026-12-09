-- Read-only role for ad-hoc analysis. Roles are cluster-wide, so it may already exist; ops set its credentials
-- outside git. Default privileges cover tables later migrations create (as this same migration user).
DO $$
BEGIN
	IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'viatica_readonly') THEN
		CREATE ROLE viatica_readonly NOLOGIN;
	END IF;
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO viatica_readonly;--> statement-breakpoint
GRANT SELECT ON ALL TABLES IN SCHEMA public TO viatica_readonly;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO viatica_readonly;
