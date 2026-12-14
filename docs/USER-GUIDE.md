# YTM Desktop user guide

## Downloads and updates

Get the app from [GitHub Releases](https://github.com/Lostepic/ytmdesktop/releases/latest). Downloads are release assets, not GitHub Packages.

- **Windows:** The x64 Setup executable is unsigned. An unknown-publisher notice is different from an antivirus detection. If security software flags the download, don't run it. See [issue #100](https://github.com/Lostepic/ytmdesktop/issues/100) for the Windows installer report. Installed copies check this repository for updates. The `RELEASES` and `.nupkg` files are for the Windows updater, not manual installation.
- **macOS:** Choose `arm64` for Apple Silicon or `x64` for an Intel Mac. Extract the ZIP and move the app to Applications. The archives are ad-hoc signed, not Apple-notarized.
- **Linux:** Install the `.deb` or `.rpm` with your package manager. Download newer packages from GitHub Releases.

In 3.5.7, **Settings → About** shows the current update status. On an installed Windows copy, select **Check for updates**. You can close Settings while an update downloads and return to **Restart to update** when it's ready. If an update fails, choose **Try again** or **View latest release**. On macOS, Linux and unpacked previews, **View latest release** opens the manual download page.

### Verify a download

Starting with 3.5.6, each release includes `SHA256SUMS`. Compare the hash for your exact filename with the one you calculate locally. In PowerShell, for example:

```powershell
Get-FileHash .\YTM.Desktop-3.5.6.Setup.exe -Algorithm SHA256
```

On macOS, run `shasum -a 256 filename`; on Linux, run `sha256sum filename`. A match confirms the file matches the published download. It does not establish that the program is safe or replace code signing. If the hash differs or security software flags the file, do not run it. [Report the version, filename, hash, and detection name](https://github.com/Lostepic/ytmdesktop/issues).

## Echo Show 5 and small displays

With spacedesk already connected on Windows, turn on **Small Display mode** using the tablet button or **Settings → Appearance**. Use the monitor button in Now Playing to choose the Echo Show display. YTM Desktop runs on your computer; this is not a separate Echo Show app.

- **Browse:** Search at the top; Home, Explore, Library, Now Playing, and Play/Pause are on the bottom bar. Swipe sideways across album rows or scroll down through the page.
- **Up Next:** Opens at the current track. Tap a row to play it, swipe or use the arrows to scroll, and select **Earlier tracks** or **More tracks** at the ends of the list to move between groups of 60.
- **Now Playing:** The artwork sits above the transport controls on tall displays and beside them on wide ones.

## Audio and integrations

Choose your source streaming quality in YouTube Music. The optional ten-band EQ under **Settings → Playback** changes tone, not bitrate or source detail.

Enable the local companion server under **Settings → Integrations** to use a compatible Stream Deck connector. Open pairing, select **Authorize** in your connector and approve the matching code in YTM Desktop. Pairing closes after approval or five minutes. Closing it cancels outstanding requests. Leave browser communication off for native connectors. The local endpoint is `127.0.0.1:9863`.

In **Authorized companions**, removing a device revokes only its current pairing. If secure storage is temporarily unavailable, try again when it recovers. You don't need to reset your profile.

For **ListenBrainz**, enter a user token and select **Save**. The field clears after saving. Settings shows whether a token is saved without displaying it again. Use **Remove** to forget it.

Now-playing export supplies local text and JSON files for OBS or other tools. SponsorBlock, Discord Rich Presence, and scrobbling are optional integrations. Performance telemetry is off by default and stays local when enabled.

## Screenshots

See the [screenshot gallery](SHOWCASE.md) for Small Display mode, Up Next, playback settings, and integrations.
