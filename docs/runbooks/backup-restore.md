# Backup and restore drill

How backups and restores work is in [ADR 0014](../adr/0014-backup-and-staged-restore.md). This page is the routine that proves a backup can actually be restored.

## Take a backup

Open **Advanced > Backup and restore** and download a backup. The file is unencrypted; store it on a disk you protect, never in this repo or a synced folder you do not control.

## Drill

```sh
python3 scripts/restore_drill.py ~/path/to/money-backup.money-backup
```

The drill copies the backup into a private temporary directory, checks the manifest digest, validates integrity and foreign keys, migrates an older schema in that copy only, opens it with the current code and reads a summary. It prints the schema versions and row counts, nothing else, and never touches the original file or the live database. Exit code 0 means the backup restores with the current code.

A failure means that backup cannot be trusted. Take a new one and drill it before relying on it.

## Schedule (owner's machine)

The database never leaves the owner's machine, so CI cannot run this drill on real data; `tests/test_restore_drill.py` covers the script on fictional data. Schedule the drill locally against the newest backup, for example with a systemd user timer:

```ini
# ~/.config/systemd/user/money-restore-drill.service
[Service]
Type=oneshot
WorkingDirectory=%h/Projects/money-app
ExecStart=/bin/sh -c 'python3 scripts/restore_drill.py "$(ls -t %h/money-backups/*.money-backup | head -1)"'

# ~/.config/systemd/user/money-restore-drill.timer
[Timer]
OnCalendar=weekly
Persistent=true

[Install]
WantedBy=timers.target
```

Enable it with `systemctl --user enable --now money-restore-drill.timer` and check results with `journalctl --user -u money-restore-drill`. Adjust the backup folder to wherever you keep downloads.
