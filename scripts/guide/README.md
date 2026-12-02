# Screenshots for the Bangla guide

The guide (`apps/web/src/help/guide-bn.md`, shown in the app under নির্দেশিকা) uses pictures
from a demo copy with made-up people, never from a real company. To take them again after the
screens change:

```bash
# 1. A separate demo database and server (ports 3200/8288), and a simulated P205.
docker compose exec -T db psql -U opentipsoi -d postgres -c "create database opentipsoi_shots"
export GUIDE_SETUP_KEY=$(openssl rand -hex 24)
cd apps/server
DATABASE_URL=postgres://opentipsoi:opentipsoi@localhost:5433/opentipsoi_shots API_PORT=3200 \
  DEVICE_PORT=8288 ADMIN_API_TOKEN=$GUIDE_SETUP_KEY UPDATE_CHECK=false npx tsx src/main.ts &
npx tsx src/sim/cli.ts --url ws://127.0.0.1:8288 --serial P20500042 &
cd ../..

# 2. Fill it, then photograph it (needs Google Chrome; playwright-core drives it).
npm run build -w @opentipsoi/web
node scripts/guide/seed-demo.mjs
npx -y -p playwright-core@1 node scripts/guide/shoot.mjs       # or: ... shoot.mjs today leave

# 3. Make them smaller (macOS):
cd apps/web/public/guide && for f in *.jpg; do sips -Z 1400 -s formatOptions 72 "$f"; done
```

Afterwards drop the demo database: `drop database opentipsoi_shots`.
