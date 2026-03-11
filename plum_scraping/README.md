# Plum Scraping: Mac Launch Guide

This guide is for launching your DigitalOcean/EC2 VM desktop from macOS and running the Plum scraping flow.

## What this assumes

- VM already has VNC server configured for user `opsgui`.
- Scraper repo exists on VM.
- You can SSH to the VM as `root`.

## Quick launch from Mac

1. Start SSH tunnel to VNC (keep this terminal open):

```bash
ssh -N -L 5901:127.0.0.1:5901 root@147.182.185.158
```

2. Open macOS Screen Sharing through that tunnel:

```bash
open "vnc://127.0.0.1:5901"
```

3. Enter your VNC password when prompted.

You should now see the VM desktop.

## Run the Plum session + fetch on the VM

Open a terminal inside the VM desktop, then:

```bash
cd ~/gcp_analytics
python3 -m venv .venv
source .venv/bin/activate
pip install -r plum_scraping/requirements.txt
```

Capture session cookies/headers:

```bash
python plum_scraping/scripts/plumpos_get_session_chrome.py --headful --org rusty --host gcpu2.plumpos.com
```

Run daily fetch:

```bash
python plum_scraping/scripts/fetch_daily_sales.py --busi-date 03/01/2026 --all-from-store-mapping
```

Expected output:

- `plum_scraping/data/<MM-DD-YYYY>/onefile.csv`

## Reconnect later

On Mac, repeat only:

```bash
ssh -N -L 5901:127.0.0.1:5901 root@<VM_IP>
open "vnc://127.0.0.1:5901"
```

## Useful VM commands

Check VNC server:

```bash
sudo -u opsgui vncserver -list
```

Start VNC server if needed:

```bash
sudo -u opsgui vncserver :1 -localhost yes -geometry 1470x900 -depth 24
```

Stop VNC server:

```bash
sudo -u opsgui vncserver -kill :1
```

## Troubleshooting

- If Mac cannot connect, verify tunnel terminal is still running.
- If VNC desktop is blank, restart VNC server on VM:

```bash
sudo -u opsgui vncserver -kill :1
sudo -u opsgui vncserver :1 -localhost yes -geometry 1470x900 -depth 24
```

- If fetch fails auth, rerun `plumpos_get_session_chrome.py --headful` to refresh cookies.

## Host Service (for frontend button flow)

This starts a small local API on the VM host that runs the session helper and returns cookies JSON.

```bash
cd ~/gcp_analytics
source .venv/bin/activate
export PLUM_HOST_SERVICE_BIND=127.0.0.1
export PLUM_HOST_SERVICE_PORT=8787
python plum_scraping/scripts/rusty_plum_host_service.py
```

Endpoint:

- `POST /rusty_plum_daily_sales_report`
- Returns `cookies`, `headers`, and `rawCookiesText` for debugging

## CI/CD Hosting

`prod` deploys now also sync and install the host service using:

- `plum_scraping/deploy/install_rusty_plum_host.sh`
- `plum_scraping/deploy/rusty-plum-host.service`

After deploy, verify on VPS:

```bash
systemctl status rusty-plum-host.service --no-pager
journalctl -u rusty-plum-host.service -n 200 --no-pager
```
