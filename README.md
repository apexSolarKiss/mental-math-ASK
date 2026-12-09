# Mental Math

Practice exact arithmetic and estimation in timed or untimed rounds. The tool runs in the browser. It remembers the last-used name and settings and keeps a local log of finalized rounds.

## Run

Serve the public directory with a static HTTP server. From this checkout:

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory public
```

Open [Mental Math](http://127.0.0.1:8000/). For the arithmetic and lifecycle checks, use Node.js 22 or newer:

```sh
node --test test/*.test.mjs
```

## Practice

Choose a mode, operation, difficulty and duration. Random draws a shuffled bag of the five operations. Enter a number or use a k, m or b suffix. In Precise mode equivalent decimal representations count equally. In Estimation mode the two endpoints of the exact ±20% interval count as within range.

Pausing hides the question and preserves the draft. Leaving the tab pauses a running round. Resume explicitly when ready. Accuracy is accepted answers divided by valid submissions. Questions per minute counts all valid submissions per minute of active practice. Correct per minute counts accepted answers per active minute. Skips and unfinished questions appear separately in the current review. Detailed responses last for the current result. Reloading during a running or paused round discards that unfinished round. Choose Finish round first to keep a partial result.

## Saved rounds and exports

Enter an optional name at setup. Start trims outer whitespace and records a blank name as `NoName`. Spelling and case distinguish participants. Try again uses the previous name and settings. A round keeps its start time in UTC, its local calendar date and its offset in minutes (local time minus UTC), even if practice crosses midnight.

Saved rounds shows the latest ten. The full log persists in this browser across reloads, midnight and downloads until you confirm Clear saved rounds. Clearing keeps the last name and settings. Summaries already present from the ten-round history retain their original IDs and timestamps. They appear as **Unlabeled (legacy)** because the old records did not capture participant, local date or offset.

The personal best uses the full log for the selected name. It ranks completed, timed rounds without a pause by correct answers per active minute, then by accuracy. Comparisons require matching mode, problem type, difficulty, duration, tolerance and scoring and generator versions.

**Export all rounds** downloads one snapshot across names and dates, oldest first. Stable round IDs let you deduplicate overlapping exports. CSV is the default. TXT is a readable report. JSON retains exact name strings, numeric metrics and nulls for unknown or undefined values. CSV uses UTF-8 with conventional quoting, empty cells for nulls, and one row per round. All three include the schema version and identify practice or review data.

The CSV writer prefixes a single apostrophe for formula-like text (including leading whitespace before a formula marker), control-character starts and existing leading apostrophes. To recover a name from a parsed CSV cell, remove one leading apostrophe if present. Use JSON when exact types or original strings matter. Spreadsheet importers vary in how they display text.

If browser storage fills or becomes unavailable, the app identifies the rounds available only in the current tab. Export before reloading or closing it to keep those rounds. The log stays on this device and browser profile. Each exported file is an independent copy.

## Review fixtures

Open [precise multiplication](http://127.0.0.1:8000/?fixture=multiply) for 37 × 48, or [estimation percents](http://127.0.0.1:8000/?fixture=estimate) for 19% of 480,000. Press Start. The first matching round opens with the fixture. Try again uses fresh questions. Fixture URLs share a separate review log, name and settings. Their exported files are marked as review data. Return to the root URL for ordinary practice.

## Source and publication

The static site is in `public/`. `math.mjs` owns the curriculum, parsing and grading. `session.mjs` owns time, round transitions, scores and settings. `round-log.mjs` stores finalized rounds and migrates the previous history. `exports.mjs` produces the three download formats. `app.mjs` connects those modules to the form. The deployment serves `public/` as its output directory.

The intended public hostname is `mental-math.a-s-k.studio`. The page shell, controls, mark, browser icons and fonts are pinned in [VENDOR.md](VENDOR.md). The source for the 1200 × 630 social image is [tools/social-card.html](tools/social-card.html). For a new card, serve the checkout, open the template at a 1200 × 630 viewport in light mode, wait for fonts and export the viewport at 1×.

The arithmetic practice model was informed by [CaseInterview’s math trainer](https://caseinterview.com/math/mathtest.php). Mental Math generates its own questions and calculates scores locally. Source licensing and third-party notices are in [LICENSE](LICENSE), [NOTICE](NOTICE) and [the design-system notices](public/ds/NOTICE).
