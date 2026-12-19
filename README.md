# 👊 Punch In

A tiny shared daily-todo tracker for two people. It's nominally for the gym, but works just as well for "eat vegetables", "drink water", "go to the bathroom" or anything else you want to do every day.

- **Home:** a big heart counting the days you've been together, your two avatars (🐶 and 🐷 by default) with today's progress, and your 🔥 duo streak (days in a row you both finished everything).
- **Sync mood** (today's emoji mood) and **Thinking of you** (tap to send a 💗; the other phone gets a notice).
- Two cards, one per person: tap a todo to punch in.
- Todos can be once a day (checkbox) or N times a day (counter, e.g. 6 glasses of water).
- Each todo is for both of you, or just one person.
- 🔥 Streaks, plus a month calendar with a progress dot per person per day.
- 💕 Special dates (anniversary, birthdays, trips): chips like *Together · day 729 · 2nd in 2 days*, marked on the calendar.
- 🩸 Optional period tracking for one of you: log start and end, and see predicted periods, the fertile window and likely ovulation on the calendar. Predictions use the average of the last six cycles, assume 28 days until there's history, and are estimates, not medical advice. Each phone can hide it.
- You see each other's check-ins, moods and 💗 within about a second.

- 🗺️ **足迹 (places):** with 📍 on (per phone, opt-in), today's punch-ins note where you are, rounded to ~1 km; the 我们 tab shows pins (💕 both of you, 🐶/🐷 one of you) on a pastel-recoloured OpenFreeMap map drawn with MapLibre (both free, no key).
- 📅 **Google Calendar:** each of you connects your own calendar (read-only); the next ~2 months are copied into the shared data so you both see each other's schedule on Home and on any calendar day. Private events show as "忙碌 🔒". Google only gives a browser a 1-hour key, so the app refreshes by itself within that hour and otherwise shows a one-tap 🔄.
- 💫 **Wish list:** things to do together, with an emoji and effort level guessed once from the words and saved.

## How it works

| Piece | Where |
| --- | --- |
| The app (`index.html`, `app.js`, `style.css`, `backend.js`) | **GitHub Pages**, this repo |
| Sign-in | **Google sign-in** via Firebase Authentication |
| Your data | One **Firestore** document (`spaces/main`), synced live to both phones |
| Who's allowed | An allowlist of two Gmail addresses in the Firestore **security rules**, enforced by Google's servers |

There are no tokens or passwords to share: each of you taps **Sign in with Google** once. Anyone else who signs in sees "not on the guest list" and can't read or write anything. Firebase's free plan is far more than two people need.

## Setup (once)

1. **Create a Firebase project** at console.firebase.google.com (Analytics not needed).
2. **Add a web app** (the `</>` icon) and copy its config object into `firebase-config.js`.
3. **Authentication → Get started → Google → Enable.** Then in *Authentication → Settings → Authorized domains*, add `<your-username>.github.io`.
4. **Firestore Database → Create database** (production mode, any location).
5. **Rules:** copy `firestore.rules.example` to `firestore.rules`, put in your two Gmail addresses, and publish it, either by pasting into *Firestore → Rules* or with `firebase deploy --only firestore:rules`. `firestore.rules` is git-ignored so your addresses stay out of this public repo.
6. Push to GitHub. Pages serves the site at `https://<your-username>.github.io/punch-in/`.
7. On each phone: open it, **Sign in with Google**, pick who you are. On iPhone, *Share → Add to Home Screen*.

Moving from the old GitHub-token setup: the first phone that signs in and still has the old token copies your `data.json` into Firestore, then forgets the token.

## Privacy notes

- The Firebase config in `firebase-config.js` is public by design. It only says which project to talk to; the security rules decide who gets in.
- Your Gmail addresses live only in the deployed rules, not in this repo.

## Running locally

```sh
python3 -m http.server 8000
# open http://localhost:8000 (add "localhost" to Firebase's authorized domains if needed)
```

## Data format

One Firestore document with these fields:

```json
{
  "people": ["Alex", "Sam"],
  "avatars": ["🐶", "🐷"],
  "together": "2025-01-01",
  "tasks": [{ "id": "gym", "name": "Gym", "emoji": "🏋️", "target": 1, "owner": "both" }],
  "checks": { "2026-12-18": { "0": { "gym": 1 }, "1": { "gym": 1 } } },
  "moods": { "2026-12-18": { "0": "😊" } },
  "miss": { "2026-12-18": { "1": 3 } },
  "periodPerson": 1,
  "periods": [{ "start": "2026-11-21", "end": "2026-11-25" }],
  "specials": [{ "id": "x1", "name": "Her birthday", "emoji": "🎂", "date": "2000-05-01", "yearly": true }]
}
```

`owner` is `"both"`, `0` or `1`. `checks[date][person][taskId]` is how many times that todo was done that day. Dates are each phone's local date.
