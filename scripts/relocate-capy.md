# Relocate Capy's worktrees and drive to D:\programs\capy

Instructions for an agent (or a person) running **outside Capy**, after Capy has been fully quit. The goal: Capy keeps using the paths it expects, but the bytes live on `D:`.

Companion script: `scripts/relocate-capy.ps1`. Read it before running it; it is deliberately verbose rather than clever.

## Why this is needed

Capy hard-codes its thread worktrees at `%USERPROFILE%\.capy\worktrees` and its drive at `%USERPROFILE%\.capy\drive`. There is no setting to change either. A Windows **directory junction** lets the app keep writing to those paths while the files sit on `D:`.

Current partial state, measured 2026-12-01:

- `C:\Users\ABC\.capy\worktrees` — 39 of 71 thread directories remain, ~84,600 files, ~3.4 GB originally
- `D:\programs\capy\worktrees` — all 71 directories have been copied but the copy is incomplete (a move was interrupted by locked files)
- `C:\Users\ABC\.capy\drive` — 340 files, 36 MB, untouched so far
- **No junction exists yet.** `C:\Users\ABC\.capy\worktrees` is still a real directory.

Because a partial move was interrupted, treat the D: copy as unverified: re-copy, verify by file count and byte total, and only then swap.

## Prerequisites

1. **Quit Capy completely.** Not minimised — quit, and confirm no process remains:
   `Get-Process | Where-Object { $_.ProcessName -like '*capy*' }`
   If anything matches, the script aborts. That is intentional: locked files are what interrupted the first attempt.
2. **Do not run this from inside a Capy thread.** No Capy agent may be touching either directory.
3. Run PowerShell as the same Windows user that owns the profile (no elevation needed for junctions; elevation may be needed to delete stubborn files).
4. ~7 GB free on `D:` (currently ~51 GB) and enough free on `C:` until the `.old-move` copy is deleted.

## What the script does

1. Aborts if any Capy process is running (unless `-Force` is passed, which you should not pass).
2. Copies `worktrees` and `drive` to `D:\programs\capy\` with `robocopy /E` (copy, not move, so nothing is destroyed by a failure).
3. Verifies the destination by **file count and total bytes** against the source; aborts if the destination is smaller.
4. Renames each source directory to `<name>.old-move`, creates a junction at the original path pointing at the D: location, and verifies the junction resolves and its target matches.
5. Deletes the `.old-move` directories only after every junction verifies.

Any failure leaves the source intact and prints the exact step that failed. Nothing is deleted before a verified copy exists.

## Running it

```powershell
# preview only — prints what would happen, changes nothing
powershell -NoProfile -ExecutionPolicy Bypass -File "D:\Projects\Public\Sancho x Dirgha for Gemini\scripts\relocate-capy.ps1" -DryRun

# do it
powershell -NoProfile -ExecutionPolicy Bypass -File "D:\Projects\Public\Sancho x Dirgha for Gemini\scripts\relocate-capy.ps1"
```

Log: `D:\programs\capy\relocation.log`.

## Verifying afterwards

```powershell
(Get-Item 'C:\Users\ABC\.capy\worktrees').Target      # -> D:\programs\capy\worktrees
(Get-Item 'C:\Users\ABC\.capy\drive').Target          # -> D:\programs\capy\drive
Get-ChildItem 'C:\Users\ABC\.capy\worktrees' | Measure-Object   # -> 71
Test-Path 'C:\Users\ABC\.capy\worktrees\<some-thread>\.git'     # -> True
```

Then start Capy and open any existing thread. Its worktree must resolve through the junction, its git status must look as it did (there are three unpushed commits in the voice thread's worktree — `jam_01M8Q9QPESPBSTQ6Y0R2H2DYKS` — check `git -C <that worktree> log --oneline -3` still shows them).

## If something goes wrong

- **Junction creation fails**: rename `<name>.old-move` back to `<name>` — the original is untouched.
- **Files refuse to delete from `.old-move`**: a process still holds them. Quit Capy, or reboot, then `Remove-Item` again. Leaving `.old-move` in place is harmless apart from disk space.
- **Capy recreates `worktrees` as a real directory** on next launch: that means the junction was replaced, usually because the app started before the swap finished. Close Capy, delete the new empty directory, recreate the junction, then start Capy.

## Out of scope for this task

Do not touch `D:\Projects\Public\Sancho x Dirgha for Gemini` — that is the project checkout and must keep working. Do not run `npm install`, do not start containers, do not touch `dirgha-server`, and do not delete anything under `C:\Users\ABC\.capy\` other than the two `.old-move` directories this script creates.
