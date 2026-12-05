# Clinic box runbook (one page)

For the person at the health centre, not for an engineer. Every step says what you do and what you should see.

## 1. Start the box (once a day)

1. Plug the laptop in. If the battery is low, charge it first.
2. Open a terminal in the Sancho folder.
3. Type `./scripts/clinic-box.sh start` and press Enter.

You should see, in order:

- `Clinic box ready.`
- `box:` followed by a folder path.
- `health:` followed by `http://127.0.0.1:4000/v1/health`.
- `clinician device (same Wi-Fi or LAN):` followed by an address like `http://192.168.1.20:4000`.
- A block of black-and-white squares. That is the QR code.
- `Press Ctrl+C to stop the box.`

Leave this window open. It is the box running.

## 2. Open Sancho on the clinician device

1. Join the clinician device to the same Wi-Fi or hotspot as the laptop.
2. Open the camera app and point it at the squares on the laptop screen.
3. Tap the link the camera offers.

You should see the Sancho start screen in the browser. The address starts with `http://192.168.` or `http://10.`. If the page does not open, the device is on a different Wi-Fi, or the laptop firewall is blocking port 4000.

## 3. Sign in as a clinician

1. Tap the clinician sign-in screen.
2. Enter the account name (for example `clinician-1`) and the password written on the card that came with the box.
3. Tap Sign in.

You should see the review queue. The first sign-in is the only time the temporary password is used; change it by creating the account again with your own password.

If the password is refused, check the capitals and the account name. There is no shared admin password.

## 4. Make a backup (every evening)

1. In the terminal, type `./scripts/clinic-backup.sh` and press Enter.
2. Wait while it prints a path that ends in `.json.gz`.

You should see:

- `backup:` followed by a path inside `backups/`.
- `database bytes:` followed by a number.
- `receipts:` followed by a number.

Copy that file to a USB drive as well. The file contains patient records and clinician signing keys. Keep the USB drive locked up.

## 5. Check a backup

1. Type `./scripts/clinic-backup.sh verify` then a space and the backup path, and press Enter.

You should see `backup is valid` and `receiptsVerified:` with a number. If the line starts with an error, do not restore from that file. Try the previous evening's backup.

## 6. Restore after a lost or broken laptop

1. Prepare a replacement laptop exactly as in step 1, but stop before creating a clinician.
2. Type `./scripts/clinic-backup.sh restore` then a space and the backup path.
3. Read the warning. Type `RESTORE` in capitals and press Enter.

You should see `restore complete`, then `receipts verified:`, then `cases:`.

If any receipt was tampered with, the restore stops before replacing anything and prints an error. The old box is untouched.

## 7. If the power goes out

1. Wait for power to return.
2. Start the box as in step 1.
3. Open the health address in the laptop browser.

You should see a line starting with `{"status":"ok"` and `"databaseIntegrity":"ok"`. A missing last entry is normal; the box keeps the record it confirmed before the cut.

If the health page shows `clinic_store_corrupt`, stop. Do not keep using the box. Restore the most recent backup.

## 8. If the disk is nearly full

The box refuses to start and prints a line starting with `clinic_low_disk:`. It names the free bytes and the minimum it needs.

1. Move old backup files to the USB drive.
2. Start the box again.

The box does not delete patient records to make space.

## 9. Check that the box is offline

Open the health address on the laptop. You should see `"airGapped":true` and `"network":"air-gapped"`.

To prove it: with the box running, ask a clinician device to open `https://example.com`. The page should fail if the laptop has no internet. The box itself refuses outbound calls even when the laptop does have internet; the health line is the evidence.

## 10. What to do when something else goes wrong

1. Type `./scripts/clinic-box.sh doctor` and press Enter.
2. Read the lines. They check the disk, the database, the clinician accounts and every receipt signature.
3. Write down the first error line and the time.
4. Do not delete the box folder. A backup and the folder itself are the two things needed to recover.

When in doubt, stop using the box and restore the last verified backup. A refused action is safe; an unsigned approval is not.
