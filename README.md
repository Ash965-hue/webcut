# WebCut: a professional video editor that runs in your browser

WebCut is a multi-track, non-linear video editor built with React, TypeScript, WebGL2, Web Audio and WebCodecs.
It runs entirely on your machine: media never leaves the browser, and the AI tools run locally too.

**Try it:** https://ash965-hue.github.io/webcut/ (deployed automatically from `main` by GitHub Actions)

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static site in dist/ (deploy anywhere, e.g. GitHub Pages)
```

Use a recent Chromium browser (Chrome or Edge 116+) for the full feature set. Safari 17+ and Firefox 130+ work for
editing; export depends on the browser's WebCodecs encoders.

## Features

### Editing
- Multi-track timeline with unlimited video and audio tracks, and track mute, solo, lock, hide and volume
- Selection, Razor and Slip tools; split at playhead; ripple delete; close gaps; overwrite-style moves
- Linked audio/video (link and unlink), multi-select (Shift-click or marquee), copy, cut, paste and duplicate
- Snapping to edits, playhead, markers and in/out points, with a snap guide
- Trim with edge handles (Alt-drag for ripple trim), nudge by frame, keyboard edit-point navigation
- Markers (rename and delete), in/out range, loop playback, J/K/L shuttle, frame stepping
- Unlimited undo/redo, autosave to IndexedDB, portable `.webcut` project files that bundle the media

### Visuals
- GPU compositor (WebGL2) with transform (position, scale, stretch, rotation), crop, opacity and 9 blend modes
- Keyframe animation for every numeric property, with linear, ease-in, ease-out, ease-in-out and hold easing
- Quick animations: Ken Burns, zoom, fade, spin. On-canvas move and scale handles with centre snapping
- 15 transitions: cross dissolve between touching clips, wipes, iris, clock, pixel dissolve, slides, zoom, blur, spin
- 13 effects: gaussian blur, sharpen, vignette, film grain, pixelate, B&W, sepia, invert, RGB split, posterize, glow, flips
- Adjustment layers and color mattes

### Color
- Exposure, contrast, highlights, shadows, saturation, vibrance, temperature, tint, hue
- Lift, gamma and gain color wheels
- 3D LUTs: import `.cube` files or use the four built-in creative LUTs, with an intensity control
- 11 one-click looks (Cinematic, Teal & Orange, Vintage, Noir, …)
- Scopes: luma waveform, vectorscope, RGB histogram
- Chroma key (green/blue screen) with similarity, smoothness, spill suppression and a screen eyedropper

### Text & captions
- Text with any font, stroke, shadow, background box, letter spacing and line height
- In/out text animations: fade, slide, pop, typewriter, blur-in
- 10 title presets: lower third, captions, neon, cinematic and more
- Import and export SRT/VTT subtitles

### Audio
- Waveforms, clip volume and pan keyframes, fade in/out, track volume, mute and solo, stereo level meters
- Record voiceover, webcam or screen straight into the timeline
- Export the mix as WAV

### Command editing (type what you want)
The command bar at the top (<kbd>Ctrl+/</kbd>) edits the project from plain-language instructions, like chatting with Claude:

> *"Cut out every pause longer than half a second, add a title 'Day One' at the start and make it look cinematic"*

- **Claude mode:** paste an Anthropic API key in the command settings (⚙). Claude reads a summary of your timeline (clip names, timings and settings; never the media) and edits it through about 30 editing tools: split, trim, move, delete ranges, keyframes, effects, looks, transitions, text, speed, tracks, project format, silence removal, scene detection, captions, loudness, export, and more. Follow-ups such as *"make it bigger"* work because the conversation is kept until you press **New chat**. Server-side model fallbacks are enabled. The key is stored only in your browser and sent only to `api.anthropic.com`; usage is billed to your Anthropic account.
- **Offline mode:** without a key, a built-in parser handles common commands. Examples: `split at 5s`, `split every 3s`, `delete 0:10 to 0:15`, `trim to 30s`, `add title "Hello" at 2s for 3s`, `lower third "Jane Doe"`, `black and white`, `cinematic look`, `blur`, `slow motion`, `speed up 2x`, `reverse`, `fade in and out`, `crossfade transition between all clips`, `ken burns`, `volume 50%`, `mute`, `remove silences`, `add captions`, `detect scenes`, `remove background`, `make it vertical`, `go to 1:30`, `export mp4 at 720p`. Chain commands with `;` or `then`.
- Every command applies immediately, and one <kbd>Ctrl+Z</kbd> undoes the whole command.

### AI tools (run locally, nothing uploaded)
- **Auto captions:** Whisper (tiny, base, small, or English-only variants) through Transformers.js. It uses WebGPU when the browser has a GPU adapter and WebAssembly otherwise. Can also translate speech to English.
- **Background removal:** MediaPipe selfie segmentation, applied live in preview and in export
- **Remove silences:** detects pauses and ripple-deletes them (jump cuts)
- **Scene detection:** finds hard cuts to the exact frame and splits the clip
- **Loudness normalization** and **beat detection** (adds beat markers)

### Export
- MP4 (H.264, with HEVC, VP9 or AV1 fallback) or WebM (VP9 or VP8), AAC or Opus audio, up to 2× project resolution
- Resolution, frame rate and quality presets; export the whole timeline or the in/out range; cancel at any time
- Project formats: 16:9, 4K, 9:16 vertical, 1:1, 4:5, 2.39:1, 4:3, or custom; 23.976 to 60 fps
- Single-frame PNG snapshots

## Architecture

```
src/
  model/      types, immutable project store with undo/redo, editing operations, property and keyframe system
  engine/     WebGL2 compositor and shaders, text renderer, playback clock, Web Audio mixer, WebCodecs exporter, LUTs
  media/      import, probing, thumbnails, waveform peaks, audio decoding
  ai/         command editing (Claude tool loop + offline parser), silence/scene/loudness/beat analysis, Whisper worker, MediaPipe segmentation
  storage/    IndexedDB autosave and .webcut bundles
  ui/         timeline, viewer, inspector, panels, dialogs
```

- **Rendering:** each visible clip is drawn by one "layer" shader into ping-pong framebuffers. The shader handles the transform, crop, effects, color pipeline, keying, transition masks and blending, reading the composite below as the backdrop. Adjustment layers use that backdrop as their source.
- **Playback:** during playback, video elements play natively at clip speed and resync when they drift. While scrubbing or exporting they are seeked to exact frames. Audio comes from decoded buffers scheduled on the AudioContext clock, so it stays sample-accurate.
- **Export:** frames render offscreen in a deterministic, frame-by-frame loop. Audio is mixed in an OfflineAudioContext, both streams are encoded with WebCodecs, and the result is muxed with `mp4-muxer` or `webm-muxer`.

For scripting and debugging, `window.webcut` exposes the stores (`project`, `time`, `ui`), the `player`, and the editing `ops`.

## Keyboard shortcuts

Press <kbd>?</kbd> in the app for the full list. The most common: <kbd>Space</kbd> play/pause, <kbd>J</kbd>/<kbd>K</kbd>/<kbd>L</kbd> shuttle,
<kbd>S</kbd> split, <kbd>Shift+Del</kbd> ripple delete, <kbd>V</kbd>/<kbd>C</kbd>/<kbd>Y</kbd> tools, <kbd>I</kbd>/<kbd>O</kbd> in/out, <kbd>M</kbd> marker, <kbd>Ctrl+E</kbd> export, <kbd>Ctrl+/</kbd> command bar.
