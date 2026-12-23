# fitbit-hub

My Fitbit data on my own server, and my own iPhone app for training with a band that has no screen.

![The app: today, the day part by part, activities, logging a set](docs/app.png)

*Screenshots use invented data.*

## The iPhone app

- **Works with the phone locked.** Pace, distance and live heart rate stay on the lock screen, with a pause button.
- **Live heart rate** straight from the band over Bluetooth.
- **Voice.** On a run it talks in my AirPods and understands "pace", "pause" or "target five thirty". Siri can start any activity.
- **Your day, part by part.** Steps, distance, calories and heart rate for sleep, every session and the hours in between.
- **One tap per set.** The next set starts from the one just logged, with a rest timer and a timer for holds.
- **Widget and alarms.**

Swift for the sensors, lock screen, speech and widget; the screens are the web app below. How to build it: [docs/IPHONE.md](docs/IPHONE.md).

## What it does

It pulls everything from the Google Health API (the old Fitbit Web API was shut down in November 2026) into SQLite when I open the app, every minute while it is open, and every 15 minutes otherwise.

**Today** says how recovered I am and what to train. Readiness, sleep score, cardio load, normal ranges and race times are my own formulas, compared with my own last 30 days.

**Live** has a mode for gym, calisthenics, gymnastics, beach volleyball, running, plyometrics, skipping rope and a quick morning set. The band has no screen, so the phone is the screen: every mode tracks length and intensity, and the set-based ones also log weight, reps, holds and jump height, with a rest timer and the next target. It keeps working without signal and sends the session later.

**The band fills the gaps.** Raised heart rate for 15 minutes or more that I did not log shows up as "What was this?", and I pick the mode and effort. I can also log a session afterwards.

**Progress** shows load (effort × minutes) per mode, records for lifts, holds and jumps, sets per muscle group, and what my journal tags do to HRV, resting heart rate and sleep. Today also suggests a bedtime and warns when several night-time signs are off.

**Heart rate is live** when the band shares it over Bluetooth (Google Health app: Connections, Fitbit Air, Share heart rate). The browser needs Web Bluetooth: Chrome on Android, or Bluefy on iPhone, since Safari has none. Otherwise the app shows the newest value Google has, with its age.

**Coach** is an AI chat that also writes gym sessions. The next weights, scores and daily plan are plain code and cost nothing. The AI only gets a short text summary, uses a small model, and stops at a monthly budget (`AI_MONTHLY_BUDGET_USD`, default $1). It is optional.

**Today** opens on a readiness ring and the numbers of the day, with a second page for body and recovery. When the band noticed a session, one tap on the right mode saves it.

**In the pocket, without the iPhone app.** During a run or a sport the screen turns black after 20 seconds and ignores touches, while GPS, heart rate and voice go on. Hold a finger on it to come back. The phone itself must not be locked: browsers stop tracking then.

**More → Set up this phone** walks through the Home Screen app, live heart rate, an iPhone widget (a script for the free Scriptable app) and Claude. The widget logs in with a Cloudflare Access service token, which the server only lets read `/api/widget`, `/api/live` and `/api/say`.

The coach is not tied to one AI. Under Coach, "Ask with" switches between the built-in chat, Claude, ChatGPT, Gemini or any other web address, and the question goes along with the same data summary. Another app is one line in `public/js/coach.js`. OpenAI (`OPENAI_API_KEY`, `OPENAI_MODEL`) or a local model such as Ollama (`LOCAL_AI_URL`, `LOCAL_AI_MODEL`) can also answer inside the app.

Instead of an API key, the Claude app can be the coach on a normal subscription: turn on Managed OAuth for the Access application, allow the redirect `https://claude.ai/api/mcp/auth_callback`, and add `https://<host>/mcp` as a custom connector on claude.ai. It can read training data and save routines.

The run screen uses the phone's GPS for pace. I set a target pace and it tells me to speed up or slow down, announces each kilometre, and answers when I ask "what's my pace". AirPods presses work too: once for status, twice for pace, three times to pause. In a browser the screen has to stay on, because phones pause GPS and Bluetooth for web pages when locked. The iPhone app does not have that limit.

Without a connected account it shows demo data.


## Stack

| Part | Language | What it does |
|---|---|---|
| `ios/` | Swift | Core Bluetooth, Core Location, Core Motion, ActivityKit, WidgetKit, App Intents, AlarmKit, Speech |
| `src/` | TypeScript | the server: Google sync, database, login check, training rules, coach |
| `public/` | JavaScript, CSS | the screens, the charts and the session engine that the app runs too |
| `scripts/` | Bash | build and deploy to the Raspberry Pi |

Node 24, Hono, `node:sqlite`, plain JS modules in the browser, hand-drawn SVG charts. It runs on a Raspberry Pi behind a Cloudflare Tunnel, and Cloudflare Access decides who gets in. The server also checks the Access token itself, and refuses tunnel traffic until Access is configured.

```
src/            server: sync, OAuth, API, Access check
src/google/     data type list, OAuth, API client
public/         the web app
ios/            the iPhone app: sensors, lock screen, voice, widget
public/js/engine.js    one session, run by both the website and the app
public/js/live.js      live activities and set logging
public/js/strength.js  exercises and next-weight rules (shared with the server)
public/js/heart.js     Bluetooth heart rate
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
npm run set-env -- GOOGLE_CLIENT_ID      # also GOOGLE_CLIENT_SECRET, CF_ACCESS_TEAM_DOMAIN, CF_ACCESS_AUD, ANTHROPIC_API_KEY
```

`set-env` reads the value hidden and sends it over ssh, so secrets only ever exist in `.env` on the Pi. Google tokens and health data stay in the database there.

You need a Google Cloud project with the Google Health API enabled and an OAuth client (type Web application, redirect `https://<host>/oauth/callback`). While the project is in Testing, Google signs you out every 7 days. Publish it under Audience and press Reconnect once to avoid that.

## License

MIT

Icons are from [Lucide](https://lucide.dev) (ISC License).
