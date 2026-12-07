import { defineRailway, github, postgres, project, service } from 'railway/iac'

// Apply with `railway config apply`. Deploys come from Railway's GitHub integration on main;
// the root Dockerfile is detected automatically.
export default defineRailway(() => {
  const db = postgres('postgres')
  const app = service('viatica', {
    // No "Wait for CI": auto-merges push to main with GITHUB_TOKEN, which starts no workflow, so
    // Railway would wait forever. The required "Ready to merge" check already gated the merged tree.
    source: github('emiliosheinz/viatica', { branch: 'main', checkSuites: false }),
    preDeploy: 'node src/db/migrate.ts',
    healthcheck: '/health',
    healthcheckTimeout: 60,
    env: { DATABASE_URL: db.env.DATABASE_URL },
  })

  return project('Viatica', { resources: [app, db] })
})
