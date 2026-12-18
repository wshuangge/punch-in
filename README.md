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
- You see each other's check-ins within ~15 seconds.

## How it works (all on GitHub)

| Piece | Where |
| --- | --- |
| The app (this repo: `index.html`, `app.js`, `style.css`) | **GitHub Pages**, public |
| Your data (`data.json`) | A separate **private** repo, e.g. `punch-in-data` |

The page talks to the GitHub API straight from the browser, using a token saved on each phone. Every punch-in is a commit to `data.json`, so the data repo's commit log doubles as a full history. There's no server and nothing to pay for.

## Setup (once, about 5 minutes)

1. **Create the data repo.** On github.com/new, make a **private** repo called `punch-in-data`. Leave it empty; the app creates `data.json` the first time it runs.
2. **Turn on Pages for this repo.** Go to *punch-in → Settings → Pages → Build and deployment*, set Source to *Deploy from a branch* and Branch to `main` / `(root)`. The app will be at `https://<your-username>.github.io/punch-in/`.
3. **Make a token.** Go to *GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token*.
   - Repository access: **Only select repositories → `punch-in-data`**
   - Permissions → Repository → **Contents: Read and write** (Metadata: read-only is added automatically)
   - Pick an expiration you're happy with (up to 1 year). When it expires, make a new one and reconnect.
4. **Open the app** on your phone, enter `your-username/punch-in-data` and the token, then pick who you are.
5. **Set up your girlfriend's phone.** Send her `https://<you>.github.io/punch-in/#repo=<you>/punch-in-data` (the repo name fills itself in) and give her the token privately, e.g. AirDrop or in person, not in a public place. She doesn't need a GitHub account.
6. On iPhone: *Share → Add to Home Screen* so it opens like an app.

Then open ⚙︎ to rename yourselves and add, edit, reorder or remove todos.

## Privacy notes

- The token can only touch `punch-in-data`, and only its file contents. Anyone with the token can read and edit your todos, and nothing else.
- The token is kept in the browser's `localStorage` on each device. *Settings → disconnect* forgets it.
- The app repo is public, but it contains no data.

## Running locally

Any static file server works:

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

## Data format

```json
{
  "version": 1,
  "people": ["Alex", "Sam"],
  "tasks": [{ "id": "gym", "name": "Gym", "emoji": "🏋️", "target": 1, "owner": "both" }],
  "checks": { "2026-12-18": { "0": { "gym": 1 }, "1": { "gym": 1 } } }
}
```

`owner` is `"both"`, `0` or `1`. `checks[date][person][taskId]` is how many times that todo was done that day. Dates are each phone's local date.
