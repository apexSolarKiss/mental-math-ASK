# Mental Math

Practice exact arithmetic and estimation in timed or untimed rounds. The tool runs in the browser. Last-used settings and the ten most recent round summaries are stored on this device.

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

Pausing hides the question and preserves the draft. Leaving the tab pauses a running round. Resume explicitly when ready. Accuracy is accepted answers divided by valid submissions. Questions per minute counts all valid submissions per minute of active practice. Correct per minute counts accepted answers per active minute. Skips and unfinished questions appear separately in the current review. Detailed responses last for the current result. History retains summaries for up to ten finalized rounds.

## Review fixtures

Open [precise multiplication](http://127.0.0.1:8000/?fixture=multiply) for 37 × 48, or [estimation percents](http://127.0.0.1:8000/?fixture=estimate) for 19% of 480,000. Press Start. The first matching round opens with the fixture. Try again uses fresh questions. Fixture URLs keep separate review settings and history. Return to the root URL for ordinary practice.

## Source and publication

The static site is in `public/`. `math.mjs` owns the curriculum, parsing and grading. `session.mjs` owns time, round transitions, scores and browser storage. `app.mjs` connects those modules to the form. The deployment serves `public/` as its output directory.

The intended public hostname is `mental-math.a-s-k.studio`. The page shell, controls, mark, browser icons and fonts are pinned in [VENDOR.md](VENDOR.md). The source for the 1200 × 630 social image is [tools/social-card.html](tools/social-card.html). For a new card, serve the checkout, open the template at a 1200 × 630 viewport in light mode, wait for fonts and export the viewport at 1×.

The arithmetic practice model was informed by [CaseInterview’s math trainer](https://caseinterview.com/math/mathtest.php). Mental Math generates its own questions and calculates scores locally. Source licensing and third-party notices are in [LICENSE](LICENSE), [NOTICE](NOTICE) and [the design-system notices](public/ds/NOTICE).
