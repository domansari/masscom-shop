# Nightly Google Drive backup (staged)

The separate scheduled worker has no HTTP handler. It uses the existing application's export format and OAuth token, and only updates Masscom-Rent-Auto-Backup.json with a dedicated nightly tag. It never deletes any file. Manual backups remain separate.

1. Copy wrangler.nightly.example.toml to a local, non-secret deployment configuration; verify the production D1 database bound as SHOP_DB, and set the actual name and ID. Do not replace or deploy over the existing app worker.
2. Set Worker secrets (do not commit secrets): RENT_DRIVE_CLIENT_ID, RENT_DRIVE_CLIENT_SECRET and SHOP_DRIVE_TOKEN_KEY. Use Rent credentials, never legacy Shop credentials.
3. Use a staging database and staging Google authorization first. Enable AUTO_BACKUP_ENABLED=true on the test worker and run the scheduled handler locally with Wrangler's test-scheduled option. Check initial creation, repeated update of the same file ID, manual backup preservation and failed upload preservation. Verify backup restore on an isolated database. Check Free plan CPU, memory, size and subrequest limits using real-sized data.
4. Once verified, deploy the distinct worker with production bindings and enable AUTO_BACKUP_ENABLED=true. Cron is 30 20 * * * (20:30 UTC = 02:00 IST next day). No public routes should be configured. To disable, set AUTO_BACKUP_ENABLED=false or remove Cron Trigger.
5. Check Worker logs and D1: SELECT last_attempt_at,last_success_at,file_id,last_error FROM nightly_drive_backup WHERE id=1; check Google Drive contents via the app. Auto backups are visible through the existing Drive backup list, subject to existing pagination limits. In-app enable/disable and status UI are not implemented in this staged change.

Do not claim production activation until the first successful run and isolated restore are verified. Do not add live credentials to this repository. A failed run leaves the last successful Drive file ID and success timestamp unchanged. Large exports may exceed the Free Worker CPU budget.
