# Open OSC Controller for Ableton

A free OSC controller for Ableton Live that runs in a web browser on a laptop, phone or tablet. Students don't
have to buy an app: they open a web page and start sending control messages to Live.

- Faders, toggles, pads, a tempo slider and an XY pad, with multi-touch.
- **Every control shows the OSC message it sends**, and the **Monitor** lists each message as it goes out and
  each reply that comes back. Students can see what OSC looks like.
- **Edit mode**: tap any control to change its address, arguments and range.
- **Share links**: the whole layout goes into a URL, so you can give the class a link to your setup.
- **Two-way**: with AbletonOSC, **Test** confirms that Live answers, and **Sync** pulls the current values
  from Live onto the controls.
- **MIDI mode**: if the bridge can't run, the page can send MIDI straight from Chrome/Edge to Live, with nothing
  to install.

## Why is there a "bridge"?

OSC travels over UDP, and **web browsers are not allowed to send UDP.** No web page can send OSC on its own.
The bridge is a small app that passes messages along. Students download it once and double-click it; it has everything built in.

```
 phone / laptop browser ──WebSocket──▶  bridge (on the Ableton computer) ──OSC/UDP──▶  Ableton Live
                        ◀────────────                                   ◀───────────  (AbletonOSC)
```

The bridge also serves the controller page on the local network, so phones on the same Wi-Fi can open it.

---

## Student setup (one-time, about 5 minutes)

**1. Download the OSC Bridge app.** There's nothing to install: it's a single app with everything built in.

| Computer | Download |
|---|---|
| Mac (Apple Silicon or Intel) | [**OSC-Bridge-Mac.zip**](../../releases/download/bridge/OSC-Bridge-Mac.zip). Double-click the zip to unzip it. |
| Windows | [**OSC-Bridge-Windows.exe**](../../releases/download/bridge/OSC-Bridge-Windows.exe) |
| Linux | [OSC-Bridge-Linux.tar.gz](../../releases/download/bridge/OSC-Bridge-Linux.tar.gz) |

The controller page shows these download buttons too, if the bridge isn't running.

**2. Install AbletonOSC** (free; it lets Live receive OSC):
   1. Download <https://github.com/ideoforms/AbletonOSC> (green **Code** button → **Download ZIP**) and unzip it.
   2. Rename the folder to `AbletonOSC`.
   3. Move it into Ableton's Remote Scripts folder:
      - **Mac:** `Music/Ableton/User Library/Remote Scripts/`
      - **Windows:** `Documents\Ableton\User Library\Remote Scripts\`
   4. Restart Live. In **Settings → Link, Tempo & MIDI**, set a **Control Surface** to **AbletonOSC**.
      (Requires Live 11 or newer.)

### First launch: getting past the security warnings

The app isn't signed with a paid Apple or Microsoft certificate, so each computer asks **once**:

- **Mac:** double-click `OSC-Bridge`. macOS says it "could not verify" the app, so click **Done**. Open
  **System Settings → Privacy & Security**, scroll down, click **Open Anyway** next to OSC-Bridge, and confirm.
  From then on a double-click just works. (Shortcut for Terminal users:
  `xattr -d com.apple.quarantine ~/Downloads/OSC-Bridge`)
- **Windows:** if the browser warns that the file "isn't commonly downloaded", choose **Keep**. When
  "Windows protected your PC" appears, click **More info → Run anyway**.
- **Both:** if a firewall or "local network" prompt appears, click **Allow**. Phones need this to connect.

## Every class

1. Open Ableton Live.
2. Double-click **OSC-Bridge**. A window opens with a QR code, and the controller opens in your browser.
3. Press **Test**; the status should say **"Ableton replied ✓"**.
4. **Phone or tablet:** connect to the same Wi-Fi and **scan the QR code** in the bridge window with the camera.
   You can also press **📱 Phones** in the controller on the laptop to show a large QR code, which is handy on a
   projector for the whole class.

Leave the bridge window open while you play. Close it to stop.

### Status light

| Light | Meaning |
|---|---|
| 🔴 red | The page can't reach the bridge. Is the bridge window open? |
| 🟠 amber | Connected to the bridge, but no reply from Ableton yet. Press **Test**. |
| 🟢 green | Ableton is replying. |

---

## Presets

Choose them in **⚙︎ Settings → Layout**.

**Ableton Mixer (AbletonOSC)** works as soon as AbletonOSC is installed:

| Control | Sends |
|---|---|
| Track faders 1–8 | `/live/track/set/volume <track> <0–1>` (0.85 ≈ 0 dB) |
| Mute 1–8 | `/live/track/set/mute <track> <0/1>` |
| Scene 1–8 | `/live/scene/fire <scene>` |
| Play / Stop / Tap | `/live/song/start_playing`, `/live/song/stop_playing`, `/live/song/tap_tempo` |
| Tempo | `/live/song/set/tempo <60–180>` |
| XY | X → `/live/track/set/panning 0 <-1–1>`, Y → `/live/track/set/send 0 0 <0–1>` |

AbletonOSC numbers things from **0**, so "Track 1" is `0`. Its full list of addresses is at
<https://github.com/ideoforms/AbletonOSC#documentation>. Students can try any of them in Edit mode.

**Generic OSC** sends `/fader/1…8`, `/toggle/1…8`, `/pad/1…8`, `/slider/1` and `/xy/1 x y`, with values from 0 to 1.
Use it with your own Max for Live patches (`[udpreceive 11000]` → `[route /fader/1 …]`) or any other OSC
software. Change the port in Settings if needed.

## Devices tab

The **Devices** tab shows the devices on a track laid out the way Live does, so students can work with
real devices from a phone. It needs AbletonOSC and the bridge (it doesn't work in MIDI mode).

- Choose a track at the top, or press **⇲ Live selection** to jump to the track and device selected in Live.
  The device chain appears as folded bars; tap one to open it.
- **EQ Eight:** a frequency curve with numbered points. Drag a point for frequency and gain, and double-tap it
  to switch the band on or off. Below it are band on/off buttons and filter-type menus, plus Freq, Gain and Q
  for the selected band.
- **Compressor:** a transfer curve you drag sideways to set the threshold, plus its knobs and Model menu.
- **Racks:** the macro knobs, under their names. Eight are shown, or 16 when the last eight have been renamed.
- **Any other device, including plug-ins:** parameters grouped automatically by name.
- **More** in a device's title bar lists any parameters the panel doesn't place.

Every move sends a message such as `/live/device/set/parameter/value 0 1 3 0.42`: track, device, parameter,
value. **Monitor** shows these messages.

How it copes with what AbletonOSC doesn't provide:
- **Dropdown options:** AbletonOSC doesn't send each dropdown's list of options, so the app uses known lists
  (EQ filter types, Compressor models) and learns each option's name as Live reports it.
- **Exact curve dragging:** a curve point is placed by the value Live displays (such as "1.25 kHz"), and
  AbletonOSC can't set a value that way. The first drag on a new computer can land slightly off. The app learns
  from what Live reports back and lands exactly after that. What it learns is saved in the browser.

## Edit mode and share links

1. Press **Edit**, then tap a control. Set its **OSC address**, the **arguments before the value**
   (for example `2` for the third track, or `0 1` for track 1, device 2), **min/max**, and whole numbers or decimals.
2. Press **Done editing**. The layout saves in the browser.
3. **⚙︎ → Copy share link** puts the whole layout into a URL. Paste it into your class notes; students who open
   it get your layout. **Export/Import JSON** saves layouts as files.

## MIDI mode (no bridge at all)

If students can't install anything, choose **⚙︎ → MIDI** on the GitHub Pages version of this page. It works in
**Chrome or Edge on a computer** (Safari has no Web MIDI).

- **Mac:** open *Audio MIDI Setup → Window → Show MIDI Studio → IAC Driver* and tick **Device is online**.
- **Windows:** install the free [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html) and create a port.
- In Live, under **Settings → Link, Tempo & MIDI**, turn on **Remote** for that port's input. Then use **MIDI Map**
  (Cmd/Ctrl+M), click a Live control and move a control on the page.

Faders send CC 20 and up, pads send notes 36 and up. Edit mode shows each control's number.

---

## For the teacher: hosting on GitHub Pages

In this repo: **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)`** → Save.
After a minute the controller is at `https://<your-username>.github.io/<repo-name>/`.

That URL is useful for:
- **MIDI mode** (above), with nothing to install;
- **OSC from the same computer** that runs the bridge, in Chrome, Edge or Firefox. The page connects to
  `ws://localhost:8080`. If Chrome asks to allow access to devices on the local network, click Allow;
- the download link and these instructions.

**Phones and tablets should scan the bridge's QR code (the `http://…:8080` address), not use the GitHub Pages URL.**
Browsers don't allow a secure `https://` page to connect to another computer on the local network
(`ws://192.168…`), only to `localhost`.

## For the teacher: how the apps are built

`.github/workflows/build-bridge.yml` builds the apps automatically on GitHub whenever the bridge or the page
changes (or by hand: **Actions → Build bridge apps → Run workflow**). It publishes them to the release named
**`bridge`**, so the download links above always point to the newest build. The work happens in
`build/build-sea.js`, which uses Node's
[single executable applications](https://nodejs.org/api/single-executable-applications.html) feature to bundle
the Node.js runtime, the bridge and the web page into one file.

To remove the Mac and Windows security warnings for good, the apps would need an Apple Developer ID
($99/year, plus notarization) and a Windows code-signing certificate. Both can be added to the workflow later.

**Already have Node.js?** You can skip the apps: download this repo and double-click `Start-Bridge-Mac.command`
or `Start-Bridge-Windows.bat`, or run `node bridge/osc-bridge.js`.

## Bridge options

```
OSC-Bridge  or  node bridge/osc-bridge.js   [--open | --no-open] [--no-qr] [--http 8080] [--osc-host 127.0.0.1] [--osc-port 11000] [--listen 11001]
```

- `--osc-host` / `--osc-port`: where OSC is sent (you can also change this in the page's Settings).
- `--listen`: the UDP port for replies. AbletonOSC replies to port 11001.
- `--http`: the port for the web page and WebSocket.
- `--no-qr`: don't print the QR code.
- `--open` / `--no-open`: whether to open the controller in the browser. The app opens it by default.

**Classroom note:** anyone on the same network who opens the bridge's address can control that computer's Live
set. That's usually fine in a classroom. Close the bridge when you're done.

## Files

```
index.html, app.js, style.css   the controller (static, works on GitHub Pages)
devices.js                      the Devices tab (device panels ported from Stagehand)
bridge/osc-bridge.js            the bridge (Node.js, no dependencies)
build/build-sea.js              packages the bridge as a double-clickable app
.github/workflows/              builds and publishes the apps on GitHub
qr.js                           small QR code generator, shared by the bridge and the page
Start-Bridge-Mac.command        launcher for people who have Node.js (macOS)
Start-Bridge-Windows.bat        launcher for people who have Node.js (Windows)
```
