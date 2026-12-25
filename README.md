# Dart Scorer

A darts scoring web app that reads your darts through a camera. It runs in the browser on iPhone (add it to your Home Screen), Android and PC (Chrome or Edge with a webcam).

**Open it:** https://charliehall10.github.io/dart-scorer/

## Games
- X01: 301, 501 or 701, with double out, straight out or master out, and optional double in. Shows checkout routes.
- Cricket: standard or cut-throat
- Around the Clock: optionally, doubles and trebles jump ahead
- Shanghai: 7, 10 or 20 rounds
- Bob's 27: doubles practice
- Free Throw: practice for stats and heatmaps

Up to 8 players per game, with saved player profiles.

## Stats
Per player: 3-dart average, first-9 average, checkout %, 180s, 140+, 100+, highest score, highest checkout, best leg, cricket marks per round, wins, average trend, a heatmap of where darts land, and hits by bed. Everything is stored on the device. You can back it up and restore it from the Stats tab.

## Camera setup
1. Mount the camera so it sees the darts side-on: a webcam clipped to a ring light around the board works best, or a phone on a stand to one side.
2. Start the camera. It finds the board by its red and green rings and lines itself up. If 20 isn't where the app put it, tap **Turn**. You can still fine-tune by dragging the four dots.
3. Leave **Keep aligned automatically** on: it re-checks the board every few seconds, so a wobbly tripod or a knocked phone is corrected by itself.
4. Throw a test dart. Adjust the sensitivity if darts are missed or phantom darts appear.

Each dart is scored when the picture settles after it lands. After three darts, pull them out: the game moves on to the next player once the board is clear. Tap any dart to correct it.

## How detection works
The app compares each settled frame with the one before the throw. It finds the new dart and uses the camera angle, worked out from the four calibration points, to tell the tip from the flight. It then maps the tip onto the board. Everything runs on the device; no video leaves it.

## Development
Plain HTML, CSS and JavaScript modules, with no build step. Serve the folder (for example `python3 -m http.server`) and open `/?sim` or `/?sim=ring` to use a simulated camera and board. `window.__sim.throw(x, y)` throws a dart at board millimetres.
