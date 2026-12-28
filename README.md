# PrintMaker Web

<img src="icons/printmaker-192.png" width="96" height="96" alt="PrintMaker icon showing a handheld printer and a photo strip">

An unofficial, browser-based client for the **We R Memory Keepers PrintMaker** handheld Bluetooth photo printer (the one HP's app abandoned). It talks directly to the printer over **Web Bluetooth (BLE)** from your browser — no companion app, no server, no Windows driver hunt.

The protocol implementation (`js/hplpp-client.js`) is a JavaScript port of the "HPLPP" (HP Lightweight Print Protocol) reverse-engineering done in [acoster/print_tool](https://github.com/acoster/print_tool), a macOS-only Python CLI. This project reuses that protocol knowledge to build a cross-platform PWA instead.

## Platform support

Web Bluetooth is a browser feature, not universal — here's what actually works:

| Platform | Browser | Works? |
|---|---|---|
| Windows | Chrome / Edge | ✅ |
| macOS | Chrome / Edge | ✅ |
| Linux | Chrome / Edge | ✅ |
| Android | Chrome | ✅ |
| **iOS / iPadOS** | **Safari (any browser)** | ❌ Apple's WebKit blocks Web Bluetooth entirely |

Each device you use (your PC, your phone) connects to the printer **directly** with its own Bluetooth radio — there's no pairing-through-one-device relay. Just open the app on whichever device you want to print from.

## Running it

No build step, no npm dependencies — it's a static site. Three ways to run it, pick based on what you need:

### Option A: quick local server (PC only)

```powershell
python -m http.server 8000
```

Open **http://localhost:8000** in Chrome or Edge. `localhost` counts as a "secure context," so Web Bluetooth works without any HTTPS setup. This won't work from your phone, though — `http://<lan-ip>:8000` is not a secure context.

### Option B: Docker, for testing from your phone too

This serves the app over HTTPS with a self-signed cert covering your machine's LAN IP, so a phone on the same Wi-Fi can reach it:

```powershell
SAN_LIST="<your-pc-lan-ip>" docker compose up -d --build
```

Then:
- **PC**: http://localhost:8080 (no cert warning, uses localhost)
- **Phone**: https://\<your-pc-lan-ip>:8443 — you'll hit a self-signed certificate warning the first time; tap **Advanced → Proceed**. That's expected (see Troubleshooting).

Find your LAN IP with `ipconfig` (look for the IPv4 address on your Wi-Fi/Ethernet adapter). If your IP changes later (DHCP), rerun with the new value and `--force-recreate` so the cert regenerates. Stop it with `docker compose down`.

### Option C: GitHub Pages (real HTTPS, no local server needed)

Push this repo to GitHub and enable Pages under **Settings → Pages → Build and deployment → Source: GitHub Actions** — `.github/workflows/deploy-pages.yml` can be run manually from **Actions → Deploy static content to Pages → Run workflow** when you want to publish the site. Once deployed, both your PC and phone just open the same `https://<you>.github.io/<repo>/` URL — no local server, no self-signed cert warning, no firewall considerations.

## Continuous integration

GitHub Actions checks JavaScript and shell syntax, validates the PWA assets, and scans Git history for credentials on pull requests and pushes to `main`. Dependabot proposes weekly updates for pinned actions. To run the asset check locally, use `python3 scripts/check-site.py`.

Pages deployment is manual and runs the same checks before packaging the files listed in the service worker's app shell, including the license and attribution notices. It uses GitHub's built-in deployment permissions and requires no repository secrets.

## Using it

Use **Dark mode** in the app header to switch themes. Your browser remembers your choice.

1. Turn the printer on and put it in pairing/discoverable mode.
2. Click **Connect**, and pick your printer from the browser's device chooser (it should show up as something like "PrintMaker...").
3. Once connected, use the **Image** tab to pick a photo (or take one on mobile — the file picker supports camera capture), or the **Text** tab to type something to print as a strip.
4. Set the number of copies and hit **Print**.
5. Use the **Printer Status** tab any time to check battery, ink level, and print queue state.

After a successful connect, the app remembers the printer locally (in your browser) so next time you can hit **Reconnect** for a quicker one-tap connect instead of the full device-picker scan.

## Troubleshooting

- **Connect hangs or the device never shows up in the chooser**: make sure the printer is actually in pairing mode (not asleep, not already connected to another device). You can inspect what it's advertising at `chrome://bluetooth-internals` in Chrome.
- **Handshake fails or times out right after connecting**: the printer's BLE stack can be slow to settle — try disconnecting and reconnecting once.
- **A print starts but stalls partway through / write errors appear in the log**: this is almost always an MTU (packet size) issue. Unlike a native app, a browser can't query the real negotiated Bluetooth packet size from the OS, so this app guesses conservatively and falls back to the smallest safe size automatically if a write fails — you'll see a warning in the activity log when that happens. If a print job dies outright, just retry it; it'll typically fall back and succeed.
- **Nothing works at all / Connect button is disabled**: check the banner at the top of the page — you're likely on a browser/OS combo without Web Bluetooth support (see the table above).
- **"Your connection isn't private" when opening the Docker HTTPS URL**: expected — the cert is self-signed by this project just so Web Bluetooth's secure-context requirement is satisfied on your phone. Tap **Advanced → Proceed**; once you click through, the browser treats it as a normal secure origin. GitHub Pages (Option C) avoids this entirely with a real cert.
- **Phone can't reach the Docker HTTPS URL at all (times out)**: Windows Firewall may be blocking the inbound port. From an elevated PowerShell: `New-NetFirewallRule -DisplayName "PrintMaker Web" -Direction Inbound -LocalPort 8080,8443 -Protocol TCP -Action Allow -Profile Private`.

## Why a PWA instead of a native Windows app

The printer's app was Bluetooth-only and macOS-only. Rather than writing (and maintaining) a separate native Windows app, a Web Bluetooth PWA runs identically on Windows, macOS, Linux, and Android from one codebase, installs to the home screen/desktop like a native app, and needs nothing installed beyond a modern Chromium-based browser.

## Credit

Protocol reverse-engineering credit: [acoster/print_tool](https://github.com/acoster/print_tool). This project is an independent, unofficial port and is not affiliated with HP, We R Memory Keepers, or the original repo's author.

## License

The original PrintMaker Web contributions are covered by the [MIT License](LICENSE).
The adapted Bluetooth protocol client (`js/hplpp-client.js`) is excluded from the
MIT grant and distributed under the [Apache License 2.0](licenses/print_tool/LICENSE).
It is a modified JavaScript/Web Bluetooth port of Alex Coster's
[`print_image.py`](https://github.com/acoster/print_tool/blob/91f3860c86910475b47af1f901e7a047a3582c9a/print_image.py)
from `acoster/print_tool` (upstream licensing commit
[`91f3860`](https://github.com/acoster/print_tool/commit/91f3860c86910475b47af1f901e7a047a3582c9a),
December 18, 2026). See the original [NOTICE](licenses/print_tool/NOTICE)
for attribution. Both licenses and the upstream NOTICE are included in the
GitHub Pages and Docker distributions and linked from the app footer.

These grants do not extend to third-party software, trademarks or other
rights not granted by the respective licensors.
