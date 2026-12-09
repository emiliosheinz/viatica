import { defineRailway, github, postgres, preserve, project, service } from 'railway/iac'

// Apply with `railway config apply`. Deploys come from Railway's GitHub integration on main;
// the root Dockerfile is detected automatically.
export default defineRailway(() => {
  const db = postgres('postgres')
  const app = service('viatica', {
    source: github('emiliosheinz/viatica', { branch: 'main', checkSuites: false }),
    preDeploy: 'node src/db/migrate.ts',
    healthcheck: '/health',
    healthcheckTimeout: 60,
    // The bot token is set in the Railway dashboard; preserve() keeps it out of this file.
    env: { DATABASE_URL: db.env.DATABASE_URL, TELEGRAM_BOT_TOKEN: preserve() },
  })

  return project('Viatica', { resources: [app, db] })
})
