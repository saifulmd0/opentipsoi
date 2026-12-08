# Updating OpenTipsoi

## From the web interface (normal way)

**Settings → Updates** (owners only) shows the version you run and any newer version, with
its release notes. OpenTipsoi checks GitHub every 6 hours; **Check for updates** checks now.

- **Install now** installs the newest version straight away.
- **Install new versions automatically** installs them by itself at an hour you choose
  (company time). Choose a time when nobody is punching in or running payroll.

What happens when a version is installed:

1. The download is checked against the OpenTipsoi signing key. A download that was changed
   or damaged on the way is refused.
2. The database is backed up into the data folder (`/data/backups`). Settings → Updates sets how
   many backups are kept (14 at first); the newest one from before an update is always kept.
3. OpenTipsoi restarts into the new version, which takes under a minute. The page reloads
   by itself. Devices reconnect and send any punches they took in the meantime.
4. If the new version cannot start, OpenTipsoi goes back to the previous one by itself,
   says so on the Updates page, and does not try that version again.

This works the same on a PC with Docker and on a MikroTik router: the container image stays
the same, and new versions are kept in its data folder (`/data`).

### When the container image itself must be updated

Now and then a version needs a newer container image (a new Node.js, for example). The
Updates page then says "needs a newer container image" instead of offering to install it.

**Docker (PC, server):**

```bash
docker compose pull server && docker compose up -d server
```

**MikroTik:** see "Updating the image" in [MIKROTIK.md](MIKROTIK.md).

The database and installed updates live on volumes/disk folders, so they are kept.

## Going back to an older version

Updates only ever move forward. To go back, remove the installed versions so the one built
into the image runs again, and restore the backup taken before the update if the database
was changed:

```bash
docker compose exec server sh -c 'rm -rf /data/updates/releases /data/updates/state.json'
docker compose restart server
sh scripts/restore.sh <backup file>
```

## Publishing a new version (maintainers)

1. Write the changes under a new heading in [CHANGELOG.md](CHANGELOG.md), e.g. `## 1.2.0`.
2. Raise `version` in `package.json` to the same number. If the Dockerfile's runtime stage
   or the Node.js version changed, also raise `opentipsoi.minImageVersion` to it.
3. Commit, then tag and push:

   ```bash
   git tag v1.2.0 && git push origin main v1.2.0
   ```

GitHub Actions then tests it, builds the images (`ghcr.io/<owner>/opentipsoi:1.2.0` and
`:latest`, for amd64, arm64 and arm/v7), and publishes a release with the signed download
that running servers install.

The signing key is the repository secret `UPDATE_SIGNING_KEY` (an Ed25519 private key in PEM
form); its public half is in `apps/server/src/updates/key.ts`. To change the key, replace
both, and release the new public key in a version signed with the old key first.
