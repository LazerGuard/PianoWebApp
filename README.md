# Piano Practice

A browser app for practising the piano with a digital piano plugged in over USB (Web MIDI). It shows the
sheet music or a falling-notes piano roll, judges every note you play, saves each practice session, and
turns your mistakes into small practice tasks. Everything runs in the browser; your songs and history stay
on your computer.

## Features

- **Follow mode (default)** – no Start button: just play, from any bar. The app follows where you are in the
  piece (jumps back and forth, repeats) and marks each bar in the sheet music green / amber / red as soon as you
  move on ("Bar 5: 7/8"). The position moves on as you play on, but only jumps to another place after
  three matching chords there, so a wrong or extra note never makes it jump. Rhythm is judged against your own tempo, so slow or free playing is fine. A session
  starts with the first note and is saved after 20 seconds of silence, so the coach and the progress views
  pick it up.
- **Hands on the keys** – *Wait* and *Play-along* start when you play the opening notes (Play-along then counts in
  on screen), repeat the loop, and save after a silence; after a pause in a *Wait* loop, playing its opening again
  starts it over. Each clean repeat counts towards a coach task, and finishing a task loads the next one. *Speed up*
  raises the tempo by 5 % after each clean repeat. In Follow mode, a hand that is not playing is not marked as missed,
  and after a short pause you can simply start another piece from your library.
- **Lesson with the coach** – one click on the Practise page, then hands stay on the piano. The coach says out loud what to
  do, counts in, listens, and picks the next exercise: first a look at what you can do, then one hand at a time, the
  metronome, both hands, back to the one or two bars that were shaky, and at the end the whole piece up to full tempo. When
  something falls apart it plays the part for you. Tapping the lowest key (or another key you choose) once, twice or three times
  means *play it for me*, *easier* or *move on*. Progress is kept, so the next lesson starts with what you learned.
  In one-hand exercises the other hand may join in; its right notes turn green but are not scored, and playing both well moves the lesson on to both hands.
  Any key skips the coach's example, and the commands are also buttons on the screen.
  Wrong keys appear as red notes with their name, and notes out of time are marked *early* or *late*.
- **Live practice** – *Wait* mode (the score waits until you play the right notes) and *Play-along* mode
  (notes are judged against the beat: correct / early / late / wrong / missed / extra), left / right / both
  hands, tempo 40–100 %, bar loops, metronome, sheet music (OpenSheetMusicDisplay) or falling notes (*Settings → Read from*; sheet music by default).
- **Tap to jump** – tap a bar in the music on the Practise page to go on from there, in every mode; *Back to top* returns to the first bar.
  A loop moves along with you. While a coach task is open, its bars stay as they are.
- **Library** – 21 built-in pieces and exercises (levels 1–5), import of MusicXML (`.musicxml`, `.xml`,
  `.mxl`) and MIDI (`.mid`) files, search and filters, export to MusicXML, backup and restore.
  Each song shows its notation as one scrolling line. Rest the mouse on it, or click or tap it, to hear the song while the
  notes scroll along; move the line first to hear it from there.
  Untick *Show sheet music* for smaller cards with just a play button. Add your own tags to songs and filter by them.
- **Add from photo** – photograph printed sheet music; Claude reads it, you check and fix each bar (with
  playback) and save it as a song.
- **Song detection** – just start playing: the app recognises which piece and which bar you are playing
  and offers to practise from there. On the Practise page it follows your position ("You're playing bar 7").
- **Coach** – after each session, rule-based tasks such as "Bars 5–6, right hand, 70 % tempo, 3 clean
  runs" (optionally an AI practice plan), with one click to start a task with the right settings.
- **Progress** – accuracy and tempo over time and a bar-by-bar heat map per song.
- **Use on iPad** – leave the piano plugged into the computer and read from an iPad (or any other device) on the
  piano: pair the two once with a QR code, and what you play shows up on the iPad over your own Wi-Fi.
  *Full page* on the Practise page hides everything but the music; − / + change its size.
- **Latency calibration** – measure the delay of your piano and computer so timing judgements are fair.

## How to use

1. Use **Chrome**, **Edge** or **Firefox** (108+) on a computer or tablet. Safari has no Web MIDI.
2. Connect the digital piano with a USB cable and switch it on. Allow MIDI access when the browser asks.
   The piano is picked up automatically and remembered (Settings lets you choose another input).
3. Pick a song in the **Library**, press **Practise** and start playing (Follow mode). For *Wait* or
   *Play-along*, choose the mode and play the first notes (or press **Start**).
4. Once, run **Settings → Latency → Measure latency** and tap along with the clicks.

### Piano on the computer, music on the iPad

1. On the computer, open the site, connect the piano and choose **Use on iPad → Show the pairing code**.
2. Scan the QR code with the iPad's camera (or open the site there, choose **Connect to computer** and type the code).
3. Pick a song on the iPad and play. Leave the site open on the computer and the computer awake.

Both devices remember the pairing. They must be on the same network; guest Wi-Fi and VPNs often keep devices apart.
The devices find each other through the public [PeerJS](https://peerjs.com) service, which sees the pairing code and
network addresses but not the notes or songs: those go directly between the devices (WebRTC, encrypted), and there is no relay
server. Notes carry the computer's time, so a slow moment on the Wi-Fi does not make them count as late. For timing in
*Play-along*, measure the latency on the iPad as well.

**Sync** (in the Library and on the link page, on either device) brings both devices up to date with each other: imported
and photographed songs, edits to songs, practice history, tasks and lesson progress. Only what the other device lacks is
sent, directly between the devices. For a song that was edited on both, the newer version stays (tags count on their own, so a new
tag on one device and a new title on the other are both kept; if the tags of one song changed on both, the newer list stays); a song imported on both
becomes one, with the practice history of both.

### Computer keyboard fallback

No piano at hand? The computer keyboard plays one octave (can be switched off in Settings):

| Keys | A | W | S | E | D | F | T | G | Y | H | U | J | K | O | L |
|------|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Note | C | C♯ | D | D♯ | E | F | F♯ | G | G♯ | A | A♯ | B | C | C♯ | D |

The home row starts at middle C (C4). **Z** / **X** shift an octave down / up.

### Photo import and AI coaching

Reading photos (and the optional AI coaching plan) uses Claude through **your own Anthropic API key**.
Enter it in Settings (or on the photo screen). The key is stored only in this browser's local storage and
is sent only to the Anthropic API. Each photographed page costs a few cents up to about thirty cents,
depending on the model chosen in Settings.

## Development

```sh
npm install
npm run dev        # dev server with hot reload
npm test           # vitest run (unit tests)
npm run typecheck  # tsc -b --noEmit
npm run lint       # oxlint
npm run build      # type-check and build to dist/
npm run preview    # serve dist/
```

To test the iPad link without the public PeerJS service, run a local [PeerServer](https://github.com/peers/peerjs-server)
and set `VITE_PEER_SERVER=host:port` when building.

The lesson coach's sentences are recorded files in `public/voice` (Kokoro 82M, Apache 2.0, voice `af_heart`). After changing a
text in `src/lesson/speech.ts`, run `scripts/voice/record.py` (instructions at the top of the file); a test fails until
texts and recordings match.

The build uses `base: './'` and hash routing (`#/library`, `#/practise/<songId>?bar=N`,
`#/progress/<songId>`, `#/lesson/<songId>`, `#/settings`, `#/photo`, `#/link/<code>`), so `dist/` works from any sub-path, e.g. GitHub Pages at
`https://<user>.github.io/PianoWebApp/`. `.github/workflows/deploy.yml` tests, builds and deploys to GitHub
Pages on every push to `main` (or by hand from the Actions tab). In the repository settings, set
*Pages → Source* to *GitHub Actions*.

## Project layout

```
src/
  App.tsx            app shell: top bar, routing, global song detection
  core/              shared types, IndexedDB (Dexie), settings, music helpers, MusicXML <-> Song
  midi/              Web MIDI input, keyboard fallback, latency calibration, useMidi hook
  link/              piano on another computer: pairing, WebRTC link, clock sync
  sync/              combining the libraries of two linked devices
  matcher/           note matcher (wait / play-along), follow-mode bar scoring, Web Worker client, session recorder
  library/           library store, MusicXML / MIDI import, built-in catalog (catalog/*.ts)
  photo/             photo import: image preparation, Claude request, checks, conversion to Song
  detect/            song / position detection (index, alignment, tracker)
  lesson/            lesson coach: decisions (engine), grading, runner, spoken lines; testing/ simulates learners
  coach/             bar statistics, task rules, task store, AI plan
  ui/app/            shell pages: Practise, Tasks & progress, Settings; router; shell CSS (app.css)
  ui/practice/       PracticeScreen, sheet music view, piano roll, metronome
  ui/lesson/         lesson page, recorded voice, piano sound for the coach's examples
  ui/link/           pairing page (QR code, code entry, link status)
  ui/library/        LibraryScreen
  ui/photo/          PhotoImportScreen, crop and bar editors, API key settings
  ui/detect/         DetectBanner, useAutoDetect
  ui/coach/          CoachPanel, ProgressView
```

## Known limitations

- MusicXML: only `score-partwise`; repeats, voltas, D.C. / D.S. are **not unfolded** (the piece is read
  straight through once); grace notes are skipped; only the first tempo mark is used.
- MIDI import: notes are quantised to 16ths (or triplet 8ths), hands are assigned per track by pitch
  range, and only the first tempo is used.
- Photo import depends on the photo quality and the model; always check the highlighted bars before saving.
- Song detection cannot tell identical passages apart (repeats, shared openings) until the music differs;
  it then shows the alternatives.
- Practising "from a bar" uses a bar loop (the practice screen always starts at the first bar of the loop
  or of the piece).
- Lessons: the coach's choices were checked with simulated learners only (`src/lesson/testing`), not with real students. The
  coach has no voice control: it would not work in Firefox, and the microphone would hear the piano.
- Data lives in this browser's IndexedDB only: clearing site data deletes it, so use *Back up library*.
- Safari (macOS and iOS) has no Web MIDI; use the link to a computer, or the computer keyboard.
- *Sync* combines both devices and never deletes: a song deleted on one device only comes back from the other. Settings and
  the API key are not synced.
