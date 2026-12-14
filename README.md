# STOE · Sound Through Our Eyes（声场舞台）

**A browser stage that lets deaf and hard-of-hearing audiences *see* music: every sound drives a simulated drumhead, and what you watch is its real vibration, not a decorative animation.**

[中文说明](README.zh-CN.md)

> **Live demo:** https://QeelinZhao.github.io/sound-through-our-eyes/ (Chrome, Edge or Safari; can be installed to the home screen)
> **Offline package:** [Releases](https://github.com/QeelinZhao/sound-through-our-eyes/releases/latest) (unzip, open `Start.html`, no internet needed)
<!-- Video (1–2 min): TODO -->

| | |
|---|---|
| ![Silver scene: the membrane at the climax, with Chladni sand and the trail behind it](docs/scene-silver.jpg) | ![Ink scene: the same physics drawn as ink on paper](docs/scene-ink.jpg) |
| ![Night Sea scene: the membrane under a moonlit sea](docs/scene-nightsea.jpg) | ![A sound sculpture: one whole song frozen into one object](docs/sculpture.jpg) |

---

## Why

Most music visualisers are made for people who can already hear the music: the picture is a light show on top of the sound. For a deaf or hard-of-hearing person the picture *is* the music, so it has to carry information. Which instruments are playing? Is this a chord or a clash? Did the chorus just come back?

STOE starts from one rule: **every moving pixel must trace back to something in the sound.** Where physics can compute what a vibrating body does, the picture comes from the simulation. Where it can't, the mapping uses a cross-modal correspondence that experiments support, and the evidence level is written down next to it (see [Evidence grades](#what-is-physics-and-what-is-a-mapping)).

## What you see

At the centre of the stage is a circular membrane, like a drumhead. The sound drives its **52 vibration modes** (Bessel modes of a circular membrane, each a driven, damped oscillator). Behind it, the stage leaves a trail: each cross-section of the trail is the real shape of the membrane along one diameter at that moment, so the whole song becomes a landscape you fly along.

On top of that:

- **Chladni sand** collects on the nodal lines, where the membrane does not move. The pattern shows which modes, and so which frequencies, are sounding.
- **A light lever:** a small mirror on the membrane reflects a spot of light (Δ = −2L∇u / (1 − |∇u|²)). Simple frequency ratios trace closed, regular figures; rough intervals make it tremble.
- **The band as one instrument.** Each instrument family gets the physical body of its family in the Hornbostel–Sachs classification:

| Family | Example stems | Body on stage | Model |
|---|---|---|---|
| Membranophones | drums | wavefronts spreading from the membrane's centre | Ricker pulse, 1/√r spreading, damping |
| Membranophones | timpani | an air-loaded drumhead in the kettle below the stage | Rayleigh air loading on both faces, kettle air spring; tuned to the piece's strongest bass pitch |
| Idiophones | cymbals | a metal ring outside the membrane | 16-inch crash as a shallow shell, 12-mode Ritz model with quadratic + cubic (von Kármán) coupling |
| Chordophones | bass, guitar, keys, strings | strings across the membrane, one per semitone | stiff string, fₙ = n·f₁·√(1 + Bn²) |
| Aerophones and voice | vocals, winds | a ring-shaped air column above the membrane | closed–open tube, fₙ = (2n − 1)·c / 4L (voice: L = 0.17 m) |

## Features

**Music in**
- 13 scenes, each a world with its own deterministic, synthesised soundtrack: Silver, Ink, Glass, Jade Palace, Night Sea, Neon Well, Forge, Spacetime, Aurora Ice, Dune Array, Peach Stream, Coral Deep, Iron Flowers.
- 10 instrumental programmes (solo piano, string trio, guzheng and dizi, ambient, bossa nova, swing, hip-hop, funk, house, cinematic orchestra), each played in the scene that shows its parts best.
- Import your own music: one file, a set of stems from the same song (up to 12), or one file split automatically into vocals, drums, bass and other.
- Live mode from the microphone (analysis runs causally, frame by frame), or record up to 90 s and analyse it like a file.
- **Lyrics:** timed `.lrc` files (including per-word timing), or paste plain text and tap Space as each line begins; the `.lrc` is written for you. Lyrics can join the picture: the chorus is set larger, sung words break into fine grains that fly into the singer's melody line, and camera cuts land on line starts. Lyrics and "lyrics in the picture" each have their own switch.

**Analysis (all in the browser)**
- Loudness (ITU-R BS.1770), onsets (SuperFlux), beat tracking by dynamic programming (Ellis 2007), switched on only when the beat is reliable.
- Section boundaries from timbre self-similarity (Foote 2000), and chorus recurrence: when a section returns, the camera returns to how it moved then.
- Chord and key: 24 major/minor templates smoothed by an HMM (Sheh & Ellis 2003) and Krumhansl–Kessler key profiles, shown as a **chord compass** around the membrane's rim that dims when confidence is low.
- Sensory roughness from spectral peaks on the Plomp–Levelt curve (Sethares 1993 parameters).
- The singer's melody line, read from the centre of the stereo image by subharmonic summation and a dynamic-programming path.
- Stem separation, two ways. **Fast:** harmonic/percussive median filtering (Fitzgerald 2010), signal processing rather than a trained model: good enough to drive the bodies, not to listen to. **AI (optional):** the HTDemucs model (Rouard, Massa & Défossez 2023) run on the graphics card with WebGPU; the STFT and its inverse are reimplemented in JavaScript, and the four stems sum back to the mix within 23 dB SNR. The melody line is then read from the clean vocal stem.

**Accessibility**
- **Haptic beat:** the phone vibrates with strong onsets, longer for harder hits (Android only).
- **Steady view** reduces camera movement, and follows the system's *reduce motion* setting.
- **Clean view** (H) hides the interface; a legend explains how the current scene turns music into picture.
- **Data page:** the numbers behind every frame (features, the 52 modes, the light-lever samples) and the full mapping table with its evidence grade.
- Chinese and English interface.

**Sharing (rendered and encoded locally)**
- Screenshot, 4K poster (32 frames accumulated), a section-by-section long scroll, a "sound sculpture" that freezes the whole song into one object, a 15-second highlight (vertical or horizontal, cut on the beat around the climax), and the whole song as an MP4 with the original audio (H.264 + AAC through WebCodecs, with a small MP4 muxer written for the project). Lyrics can be rendered into both videos.

**Privacy**
- Imported music is analysed on the device and kept in the browser's own storage (IndexedDB). Nothing is uploaded. The AI split also runs on the device: only the model itself is downloaded (once, from Hugging Face) and cached by the browser.

## What is physics and what is a mapping

Each visual is labelled with one of these grades, from the design blueprint:

- **Physics:** produced by the simulation itself
- **A:** several experiments agree
- **B:** supported by experiment
- **C:** needs user testing

| Sound | Visual | Grade | Basis |
|---|---|---|---|
| Modal amplitudes | membrane height and pattern | Physics | driven damped modes |
| Nodal lines | where the sand gathers | Physics | Chladni patterns |
| Onsets | particles thrown from where the membrane moves most | Physics | transients drive the modes |
| Interval consonance / roughness | closed vs. trembling light figure | Physics | light lever; Plomp & Levelt 1965 |
| Pitch / spectral centroid | height of the trail (high is up) | A | Spence 2011 |
| 16 frequency bands | per-band lights in some scenes | A | normalised to the piece |
| Loudness | speed, camera pull-back, brightness | B | Marks 1987 |
| Groove vs. flow | sharp wavefronts and beat arches vs. long lines | B | periodicity of the onset envelope |
| Section change | trail turns, camera changes side | C | Foote 2000 novelty |
| Emotion (valence / arousal) | small warm/cool shift, particle activity | C | Palmer et al. 2013; low confidence |

Two rules from the blueprint are kept throughout: **hue never encodes pitch** (there is no evidence for that correspondence), and every mapping is normalised **within the piece**, because cross-modal correspondences are relative.

## Safety

Flashing is a real risk for a visual system. The renderer limits how fast overall brightness can rise, uses gradual pulses rather than hard cuts on the beat, and avoids large-area flashes. These measures are applied effect by effect; there is not yet one global limiter that measures flash frequency against WCAG 2.3.1, and no recording has been checked with a photosensitivity analysis tool. See [Limitations](#limitations-and-known-issues).

## Architecture

```mermaid
flowchart LR
  IN["Audio in<br/>scene soundtrack · file · stems · mic"] --> AN["Analysis<br/>audio.js · live.js"]
  IN --> SEP["Stem split<br/>separate.js · demucs.js"]
  SEP --> TR["Instrument bodies<br/>tracks.js · sim-worker.js"]
  IN --> VO["Melody line<br/>voice.js"]
  AN --> ST["Stage<br/>stage.js · world.js · band.js"]
  TR --> ST
  VO --> ST
  LY["Lyrics<br/>lyrics.js"] --> ST
  ST --> OUT["Screen · data page · exports"]
```

| Module | Role |
|---|---|
| `audio.js` | Offline analysis of a whole piece; the membrane modal engine; chords, key, roughness, beats, chorus detection |
| `live.js` | The same features computed causally for the microphone |
| `songs.js` | The 13 scene soundtracks and 10 programmes, synthesised as separate stems; reverb by FFT convolution |
| `tracks.js` | Maps each stem to its instrument family and drives that body with the stem's own signal |
| `sim-worker.js` | Integrates the nonlinear cymbal model in a background worker |
| `separate.js` | Harmonic/percussive stem separation |
| `demucs.js` | AI stem separation: HTDemucs through ONNX Runtime Web (WebGPU), with the model cached in the browser |
| `lyrics.js` | Lyrics: `.lrc` parsing, layout, chorus emphasis and the grains that fly into the melody line |
| `voice.js` | Lead-vocal pitch line |
| `scenes.js` | Scene definitions and the mapping table with evidence grades |
| `stage.js`, `world.js`, `band.js`, `sculpture.js` | Rendering with three.js (WebGL 2): membrane, particles, worlds, instrument figures, the end-of-song sculpture |
| `data.js` | The data page |
| `export.js` | Posters, long scroll, MP4 export and muxing |
| `lib.js` | "My library": imported songs and cached analyses in IndexedDB |
| `sync.js` | Live sync: one device leads, others follow |
| `i18n.js`, `i18n-en.js` | Chinese / English |
| `app.js` | Interface, playback, keyboard shortcuts |
| `models.json` | Precomputed timpani (52 modes) and cymbal (12 modes, coupling tensors) models, exported by the Python physics core in `stoe-physics/` |

There is no framework and no package manager. The page is plain ES modules plus three.js r160.

### Build pipeline

| Script | What it does |
|---|---|
| `build_preview.py` | Bundles every module, `models.json` and three.js into one HTML file (`stoe-preview.html`, about 3.4 MB). Each module becomes a blob URL with its imports rewritten, so it opens by double-click with no server and no network. Also writes a fixed 16:9 "frame" edition. |
| `build_web.py` | Turns that file into an installable web app: manifest, service worker (offline after the first visit) and icons. `python3 build_web.py .` writes it to the repository root, which GitHub Pages serves. Needs Pillow. |
| `publish.sh` | Removes the development hook, runs both builds (the site at the root) and packs the offline zip into `dist/`. |
| `dev_server.py` | A small static server with caching off, for development. |

## Run it

**No install:** download the offline package from [Releases](https://github.com/QeelinZhao/sound-through-our-eyes/releases/latest), unzip it and open `Start.html` in Chrome, Edge or Safari. It needs a browser with WebGL 2 and Web Audio. Fonts load from Google Fonts when online and fall back to system fonts offline.

**From source:**

```bash
python3 dev_server.py 8000 .        # then open http://localhost:8000/stoe-stage/
python3 build_preview.py            # single-file build
sh publish.sh                       # rebuild the site at the root and dist/STOE-offline.zip (pip install pillow)
```

**Host it:** this repository is already a site: GitHub Pages serves its root. Elsewhere, upload `index.html`, `sw.js`, `manifest.webmanifest` and the icons to any static host (Netlify, a school server). Over https it can be installed to the home screen and works offline after the first visit.

**Keyboard:** Space play/pause · ← → seek 5 s · 1–9, 0 scenes 1–10 · ⇧1–⇧3 scenes 11–13 · [ ] previous/next scene · F follow the trail · H clean view · V melody line · G lyrics · P screenshot · ⇧P 4K poster · L library · ? all shortcuts.

## Limitations and known issues

I'd rather list these than have a reader find them.

- **No user testing yet.** The system is designed for deaf and hard-of-hearing viewers, but it has not yet been tested with them. Every grade-C mapping is unconfirmed until it is.
- **The blueprint is bigger than the build.** The design document describes a live-concert system (mixing-desk multitrack input, a Rust audio engine, WebGPU, score following, haptic seats, AR). What exists today is the browser stage described above. The Ink scene, for example, is not the Navier–Stokes ink simulation the blueprint plans.
- **Fast stem separation** is median filtering, not a learned model, so the kick drum leaks into the bass stem. The **AI split** fixes this but needs a browser with WebGPU (recent Chrome or Edge), a one-time 166 MB download, and about 2–3 minutes for a 4-minute song with the page in front; the stage pauses while it runs.
- **Chord detection** uses major and minor triads only. Seventh chords are reduced to triads, and on jazz the key estimate is often wrong; the compass dims when confidence is low.
- **Live sync** works across devices only when the page runs inside claude.ai for signed-in viewers. Self-hosted or offline, it reaches other tabs of the same browser only. Only the built-in pieces can be followed.
- **Haptic beat** is Android only: iPhone browsers have no Vibration API.
- **Photosensitivity safety** is handled effect by effect, without a global measured limiter or a formal scan (see [Safety](#safety)).
- **Long recordings:** chorus detection has no length cap; a 30-minute import used about 300 MB in a test.
- **Video export** needs WebCodecs (`VideoEncoder`), which not every browser has.
- **The cymbal model** is a 12-mode truncation, which exaggerates its nonlinear frequency shift.

## Roadmap

From the design blueprint, in order:

1. User study with deaf and hard-of-hearing viewers: identify the instrument, the soloist, call and response, consonance; rate emotion (SAM scale). Spectrogram and level meters as the control.
2. Add a global flash limiter and scan exported videos.
3. Multitrack input from a mixing desk, so each instrument drives its own body with no separation.
4. Score following (MusicXML, online DTW after Dixon 2005) for concerts.
5. A real fluid for the Ink scene (Stable Fluids, Stam 1999).
6. First live performance with a school band.

## User testing

Not yet done (see [Limitations](#limitations-and-known-issues)).
<!-- TODO: who tested it, how many people, what they were asked to do, and what changed as a result. Please don't fill this in until a test has happened. -->

## Who made this

**QeelinZhao**: the project's creator and designer.

The idea, the direction and the decisions in STOE are mine:
- **Starting point:** a concert visualiser for deaf and hard-of-hearing audiences, where the picture comes from the physics of the sound itself, not decoration. The raw numbers live on their own data page, and every mapping carries its evidence grade.
- **Design:** the worlds and visual styles of the 13 scenes; the physical body given to each instrument family; the camera language (smooth and dramatic, never shaking); features such as the melody line, lyrics in the picture, the sound sculpture, journeys, live sync and the 15-second highlight.
- **Standards:** no light pollution or full-screen flashes, no haze or motion blur over the membrane and particles, no clutter; physics is the subject and scenery is only context.
- **Review:** across more than a hundred versions, I looked at every one and decided what stayed, what was dropped and what was redone.

The code was written with an AI coding assistant, Claude Code (Anthropic): I set the design and the requirements and checked each version; the AI wrote the code to them.

Contact: open an [issue](https://github.com/QeelinZhao/sound-through-our-eyes/issues) in this repository.

## References

- Spence, C. (2011). Crossmodal correspondences: A tutorial review. *Attention, Perception, & Psychophysics*, 73, 971–995.
- Matthews, T., Fong, J., & Mankoff, J. (2005). Visualizing non-speech sounds for the deaf. *ASSETS 2005*.
- Fletcher, N. H., & Rossing, T. D. (1998). *The Physics of Musical Instruments* (2nd ed.). Springer.
- von Hornbostel, E. M., & Sachs, C. (1914). Systematik der Musikinstrumente. *Zeitschrift für Ethnologie*.
- Plomp, R., & Levelt, W. J. M. (1965). Tonal consonance and critical bandwidth. *JASA*, 38, 548–560.
- Sethares, W. A. (1993). Local consonance and the relationship between timbre and scale. *JASA*, 94, 1218–1228.
- Marks, L. E. (1987). On cross-modal similarity: Auditory–visual interactions in speeded discrimination. *JEP: HPP*, 13, 384–394.
- Kitagawa, N., & Ichihara, S. (2002). Hearing visual motion in depth. *Nature*, 416, 172–174.
- Maeda, F., Kanai, R., & Shimojo, S. (2004). Changing pitch induced visual motion illusion. *Current Biology*, 14, R990–R991.
- Evans, K. K., & Treisman, A. (2010). Natural cross-modal mappings between visual and auditory features. *Journal of Vision*, 10(1):6.
- Palmer, S. E., Schloss, K. B., Xu, Z., & Prado-León, L. R. (2013). Music–color associations are mediated by emotion. *PNAS*, 110, 8836–8841.
- Foote, J. (2000). Automatic audio segmentation using a measure of audio novelty. *ICME 2000*.
- Ellis, D. P. W. (2007). Beat tracking by dynamic programming. *Journal of New Music Research*, 36, 51–60.
- Böck, S., & Widmer, G. (2013). Maximum filter vibrato suppression for onset detection. *DAFx-13*.
- Fitzgerald, D. (2010). Harmonic/percussive separation using median filtering. *DAFx-10*.
- Sheh, A., & Ellis, D. P. W. (2003). Chord segmentation and recognition using EM-trained hidden Markov models. *ISMIR 2003*.
- Krumhansl, C. L. (1990). *Cognitive Foundations of Musical Pitch*. Oxford University Press.
- Goto, M. (2006). A chorus section detection method for musical audio signals and its application to a music listening station. *IEEE TASLP*, 14, 1783–1794.
- Dixon, S. (2005). Live tracking of musical performances using on-line time warping. *DAFx-05*.
- Stam, J. (1999). Stable fluids. *SIGGRAPH 99*.
- Rouard, S., Massa, F., & Défossez, A. (2023). Hybrid Transformers for music source separation. *ICASSP 2023*.
- ITU-R BS.1770: Algorithms to measure audio programme loudness and true-peak audio level.
- W3C. WCAG 2.2, Success Criterion 2.3.1: Three Flashes or Below Threshold.

## License

[MIT](LICENSE): anyone may use, change and share the code, as long as the copyright notice is kept.

Third-party:
- three.js r160, © 2010–2023 three.js authors, MIT licence, bundled; the full text is in `THIRD-PARTY-LICENSES.txt`.
- HTDemucs weights by Meta (MIT), ONNX export [Ghilda/htdemucs-onnx](https://huggingface.co/Ghilda/htdemucs-onnx) (MIT), and [ONNX Runtime Web](https://onnxruntime.ai) (MIT): loaded at run time only when the AI split is used, not included here.
- Fonts: Noto Serif SC, Noto Sans SC, Ma Shan Zheng and JetBrains Mono from Google Fonts (SIL Open Font License), loaded at run time.
