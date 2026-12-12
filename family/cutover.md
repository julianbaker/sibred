# Switching a stock Immich v3.4.2 server to the family fork

The plan for moving an existing server to the fork, with a rehearsal first and a rollback. Server-specific
details (hostnames, accounts, expected counts) belong in your own notes, not here.

## The supported path

The people migration (`1795700000000-FamilyPeopleOnly`) makes the people the family's, so **the family has to exist
before the upgrade to this version**. All migrations of one start run in one transaction: if the people migration
refuses (people exist, no family), the whole start rolls back, including the family tables `family-setup` needs. So
there is no "start, stop, set up, start again". The order is:

1. Run the version **before** the people migration (a fork build whose last family migration is
   `1795690000000-FamilyAccessAllMembers`). A stock Immich v3.4.2 server first goes to that fork build.
2. On it: `immich-admin family-setup`, then `immich-admin family-add-member` for every existing account.
3. Upgrade to this version.

A fresh server with no people at all can start straight on this version. A server that has people and no family
refuses to start on this version, with a message that says to do the above.

## Before the day

1. **Build the images** from the `family` branch (or pull tagged builds): the version before the people migration
   and this one: `docker build -f server/Dockerfile -t sibred-server:<commit> .`
2. **Rehearse on a copy of last night's database dump.** Copy the newest `immich-db-backup-*.sql.gz` from the
   server's backups folder to the build machine (read-only copy; don't touch the server). Restore it into a
   throwaway Postgres (the compose file in `family/rehearsal/` has one), run the steps below against it, and keep
   the numbers (photos, named people, birth dates, face assignments) to compare with the real switch. The upgrade
   logs every person it folded or left for review (`People upgrade: ...`) and every name that the copies disagreed on.
3. **Universal Links** (only if the iPhone app should open invite links and one-time sign-in links): the server answers
   `/.well-known/apple-app-site-association` once `IMMICH_FAMILY_IOS_APP_ID` is set. Apple's CDN fetches
   that file from anywhere in the world, so exempt that one path from geo-blocking and bot filtering in
   the reverse proxy.
4. Tell the family when the server will be briefly offline.

## The switch (about 15 minutes, twice)

1. **Back up.** In Immich: Administration -> Backups -> create a backup now (or `pg_dump --clean --if-exists`).
   Copy the dump, `docker-compose.yml` and `.env` somewhere safe.
2. **Stop the server:** `docker compose down` (volumes stay).
3. **Edit `docker-compose.yml`:** set the `immich-server` image to the **version before the people migration**. Keep
   the database, Redis and machine-learning services exactly as they are (machine learning stays the stock v3.4.2
   image).
4. **Edit `.env`:**
   ```
   # the family features are always on; IMMICH_FAMILY_ENABLED is ignored (a startup warning says so if set to false)
   # optional
   IMMICH_FAMILY_IOS_APP_ID=<team id>.<bundle id>
   IMMICH_FAMILY_APP_URL=<TestFlight public link>
   ```
   The family reuses the admin's face-recognition group, so `family-setup` stops with a diagnostic if that
   group is shared with an account that will not be in the family. Have that account leave the group
   first (People, Leave group), or add them to the family.
5. **Start:** `docker compose up -d`, then `docker compose logs -f immich-server` until the `Family...` migrations
   succeed and `No schema drift detected`.
6. **Create the family:**
   `docker compose exec immich-server immich-admin family-setup --email <admin email> --name "<Family name>"`
7. **Existing accounts** (relatives who already have one):
   `docker compose exec immich-server immich-admin family-add-member --email <email> --role member`
8. **Back up again, then upgrade:** `docker compose down`, set the image to this version, `docker compose up -d`,
   and watch the log for `FamilyPeopleOnly` to succeed and for the `People upgrade:` lines.
9. **Smoke test** in a browser:
   - sign in; the timeline count matches; People shows the old names;
   - the map shows tiles (OpenFreeMap);
   - Family -> make an invite link -> open it in a private window -> the join page shows the family name
     (don't finish signing up unless you mean to);
   - a family member's account sees the admin's photos.

## Rollback

If anything is wrong **before relatives start using it**:

1. `docker compose down`
2. Restore the database from the step-1 dump (Administration → Backups restore on a fresh stock
   server, or `psql --single-transaction` into an emptied database). The people upgrade is not additive: it
   folds each member's people into the family's, replaces their pictures with new versioned files and deletes
   the old per-member picture files, and it cannot be undone from the fork (its `down` refuses). The backup is
   the only way back.
3. Set the `immich-server` image back to `ghcr.io/immich-app/immich-server:v3.4.2`, remove the
   `IMMICH_FAMILY_*` lines from `.env`, and `docker compose up -d`.
4. **Cut the people pictures again.** The upgrade may have deleted the old picture files, so after the restore
   open Administration → Jobs and run **Generate Thumbnails** with **All** (the force option) so every person's
   picture is made again. Then let the nightly clean-up run.

Photos and videos are files on disk and are never changed by the switch. Anything uploaded after the
switch is in the upload folder but not in the restored database; re-upload those after a rollback.

## After the switch

- The fork never updates by itself: follow `family/upgrade.md` for each new Immich release.
- iPhone app builds on TestFlight expire after 90 days; upload a new build before then.
