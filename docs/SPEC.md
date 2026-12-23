# Build prompt: from data viewer to training coach

Turn this self-hosted Fitbit dashboard into something worth opening instead of the official app. The official app shows
numbers; this one should say **what they mean and what to do today**, and it should log the training a watch cannot see.

## Who it is for
One person who runs, lifts and does plyometrics, wants to be generally fit, and logs on a phone between sets.

## Build
1. **Premium-style insights, computed locally.** Readiness (HRV, resting heart rate, sleep and load against the person's own
   baseline), sleep score with sleep debt and regularity, cardio load with a target range, heart rate zones, health-metric
   ranges with out-of-range flags, race predictions, training paces, and links between habits and recovery.
2. **Today's session.** One recommendation (run, strength, plyo, easy, rest) with its reasons, from readiness, weekly goals and
   what was done in the last days.
3. **Gym mode.** Full-screen on the phone. Weight, reps, reps in reserve; one tap per set; automatic rest timer; last time's
   numbers and the next target in view. It must survive a reload, a locked phone and no signal.
4. **Next weight and next jump.** Double progression with reps in reserve, deloads, and return after a break. Plyometrics:
   ground contacts, 48 h between sessions, level progression, jump height/distance tracking and a fatigue check.
5. **AI coach.** Free questions, a session review, and a training plan that can be saved as gym routines.

## Token rule
Arithmetic never goes to a model. The rules engine picks weights, loads and scores for free and works offline. The model only
gets what needs language or judgement, and then:
- the cheapest capable model by default, changeable in `.env`; low effort; short answers
- a compact text summary (hundreds of tokens), never raw data, names or GPS
- prompt caching, reuse of identical answers, only the last few chat messages
- every call logged with its cost, and a hard monthly budget enforced on the server
- without an API key everything else still works, and the same summary can be copied into any chat app

## Constraints
- Keep the stack: Hono, `node:sqlite`, plain JS modules, SVG charts. Additive database changes only.
- Never invent numbers. With too little history, say how many nights are missing. Say that scores are this app's own formulas.
- Google's API has no live heart rate. The watch can broadcast it over Bluetooth, so use that during activities, and
  always show the age of a value that came through Google.
- Data must be fetched when the app is opened, not on a timer the person has to wait for.
- Secrets only in the server `.env`. Nothing personal in the repo.

## Done when
- Formulas, progression rules, API validation, budget and offline re-sends have tests.
- Gym mode has been used end to end in a phone-sized browser: start, log, reload in the middle, finish, see the next target.
- Every screen has been looked at with demo data and with an empty account.

## Update: a band without a screen

The Fitbit Air has no display, so the phone is its screen and the band only collects data.

- Six main modes: gym, calisthenics, gymnastics, beach volleyball, running, plyometrics. All track length and intensity. No game data such as scores.
- Gym, calisthenics, gymnastics and plyometrics also log sets: weight, reps, seconds held, jump height.
- Load is effort (1-10) × minutes, so all modes compare. Heart rate reads low for lifting and skills, so it only fills in when a session was not rated.
- Everything logged reaches the AI coach. The aim is getting stronger and jumping higher.
