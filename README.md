# fitbit-hub

My Fitbit data on my own server, plus a run coach that talks in my AirPods. It has since grown into my own iPhone app.

![The iPhone app: today, the day part by part, activities, logging a set](app.png)

*Screenshots use invented data.*

## The iPhone app

I made it because phones stop tracking for web pages when the screen locks, and my band has no screen.

- Tracks pace, distance and heart rate with the phone locked, and shows them on the lock screen
- Live heart rate straight from the band over Bluetooth
- Talks in my AirPods on a run and understands "pace", "pause" or "target five thirty"
- Shows what each part of the day added: steps, distance, calories and heart rate
- Logs a set with one tap, with a rest timer and the next target
- Siri, a widget and alarms

Built with Swift (Core Bluetooth, Core Location, ActivityKit, App Intents, AlarmKit) around the web app. Its source is not in this repository. What you find here is the first version: the web app and the server.

## The web app

It pulls everything from the Google Health API (the old Fitbit Web API was shut down in November 2026) into SQLite every 15 minutes and shows it as a web app I keep on my phone's home screen: steps, heart rate, sleep stages, HRV, SpO2, VO2 max, weight, workouts and the rest.

The run screen uses the phone's GPS for pace. I set a target pace and it tells me to speed up or slow down, announces each kilometre, and answers when I ask "what's my pace". AirPods presses work too: once for status, twice for pace, three times to pause.

Fitbit doesn't give live data through the API, so heart rate gets added to a run after the watch syncs. The phone screen has to stay on while running, because iOS pauses GPS for web pages when it's locked.

Without a connected account it shows demo data.

## Stack

Node 24, Hono, `node:sqlite`, plain JS modules in the browser, hand-drawn SVG charts. It runs on a Raspberry Pi behind a Cloudflare Tunnel, and Cloudflare Access decides who gets in. The server also checks the Access token itself, and refuses tunnel traffic until Access is configured.

```
src/            server: sync, OAuth, API, Access check
src/google/     data type list, OAuth, API client
public/         the web app
public/js/tracker.js   GPS filtering, splits, pace, coaching, voice commands
scripts/        build, deploy to the Pi, set secrets on the Pi
```

## Running it

```sh
npm install
npm test
npm run dev        # localhost:8096, demo data
```

Deploying to a Pi:

```sh
cp .deploy.env.example .deploy.env   # ssh host, public URL, time zone
npm run deploy
npm run set-env -- GOOGLE_CLIENT_ID      # also GOOGLE_CLIENT_SECRET, CF_ACCESS_TEAM_DOMAIN, CF_ACCESS_AUD
```

`set-env` reads the value hidden and sends it over ssh, so secrets only ever exist in `.env` on the Pi. Google tokens and health data stay in the database there.

You need a Google Cloud project with the Google Health API enabled and an OAuth client (type Web application, redirect `https://<host>/oauth/callback`). While the app is in Testing, Google signs you out every 7 days and you have to press Reconnect.

## License

MIT
