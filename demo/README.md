# Demo video

`record.mjs` records a one-minute product video of DealWatch for the Grokathon submission ("a
short video demo of your 2 workflows"). It drives the real customer site and ops console against
your local data in headless Chrome, inside a presentation stage with title slates, captions,
camera zooms and highlights, then adds an original soundtrack. Nothing on screen is mocked.

Output: `demo/out/dealwatch-demo.mp4` (1080p30 H.264, AAC 48 kHz, about 65 s).

| Time | Scene |
|---|---|
| 0:00 | Intro: "Know when to buy", live catalog counters |
| 0:04 | How it works: webhook → Grok Bot routine → DealWatch tools over MCP |
| 0:08 | Workflow 1: a plain-language request becomes a watchlist; the console shows each tool call |
| 0:28 | Prediction: buy-or-wait advice and the price forecast (sandbox product) |
| 0:35 | Workflow 2: a price check finds a new product, the market workflow updates the watchlist and alerts the customer |
| 0:53 | Grok Bot connection: two webhook routines, 17 tools |
| 0:58 | Outro |

## Requirements

- Google Chrome or Chromium (or set `CHROME_PATH`) and `ffmpeg` on your PATH.
- About 1.5 GB of free memory for the headless browser.
- DealWatch running with the sandbox market on and automatic checks off, so the market workflow
  happens on camera. In `.env`:

  ```bash
  SANDBOX_MARKET=on
  SIM_SPEED=1440
  MONITOR_INTERVAL_SEC=0
  ```

  Workflow 2 relies on a sandbox mouse that "launches" shortly after the sandbox is seeded and is
  picked up by the first price check. If you have already run a price check since seeding, set
  `SANDBOX_MARKET=off`, restart (this removes the sandbox), set it back to `on` and restart again.

## Record

```bash
npm run demo:video          # from the repo root; installs playwright-core into demo/ the first time
```

Options (environment variables): `CUSTOMER_URL`, `CONSOLE_URL`, `OUT`, `CHROME_PATH`,
`EMPLOYEE_EMAIL`, `EMPLOYEE_PASSWORD`, `DEBUG=1` (logs each step), `KEEP_WORK=1` (keeps the
silent video, cue sheet and music in `out/.work`).

Each run signs up a fresh customer ("Alex"), creates a watchlist and clicks **Check prices now**
in the console.

## Grok Bot

The captions follow whoever is operating. With `GROK_BOT_MODE=webhook` and Grok Bot connected
(see `docs/GROK_BOT_SETUP.md`), the workflows on screen are Grok Bot's own runs. Without it, the
video says the labeled stand-in ran them. Connect Grok Bot and re-record for the submission.
Grok Bot takes longer than the stand-in, so scenes may run a few seconds longer; the music follows
the actual cut times.

## Files

- `stage/index.html`: the presentation stage (slates, browser frames, camera, captions, highlights).
- `record.mjs`: the script; scenes are in order under "the film".
- `music.mjs`: synthesizes the soundtrack (120 BPM, original) from the cue sheet the recorder writes,
  so drops and hits land on the cuts.
