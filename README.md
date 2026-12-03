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
The bridge is a small program (one file, no extra packages) that passes messages along:

```
 phone / laptop browser ──WebSocket──▶  bridge (on the Ableton computer) ──OSC/UDP──▶  Ableton Live
                        ◀────────────                                   ◀───────────  (AbletonOSC)
```

The bridge also serves the controller page on the local network, so phones on the same Wi-Fi can open it.

---

## Student setup (one-time, about 5 minutes)

**1. Install Node.js** (free) from <https://nodejs.org>, using the LTS version.

**2. Install AbletonOSC** (free; it lets Live receive OSC):
   1. Download <https://github.com/ideoforms/AbletonOSC> (green **Code** button → **Download ZIP**) and unzip it.
   2. Rename the folder to `AbletonOSC`.
   3. Move it into Ableton's Remote Scripts folder:
      - **Mac:** `Music/Ableton/User Library/Remote Scripts/`
      - **Windows:** `Documents\Ableton\User Library\Remote Scripts\`
   4. Restart Live. In **Settings → Link, Tempo & MIDI**, set a **Control Surface** to **AbletonOSC**.
      (Requires Live 11 or newer.)

**3. Download this controller**: on this repo's GitHub page, **Code → Download ZIP**, then unzip it.

## Every class

1. Open Ableton Live.
2. Double-click **`Start-Bridge-Mac.command`** (Mac) or **`Start-Bridge-Windows.bat`** (Windows).
   - Mac, first time only: macOS blocks it, so **right-click → Open → Open**.
   - Windows, first time only: if the firewall asks, click **Allow** (needed for phones).
3. The controller opens in your browser. Press **Test**; the status should say **"Ableton replied ✓"**.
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

## Edit mode and share links

1. Press **Edit**, then tap a control. Set its **OSC address**, the **arguments before the value**
   (for example `2` for the third track, or `0 1` for track 1, device 2), **min/max**, and whole numbers or decimals.
2. Press **Done editing**. The layout saves in the browser.
3. **⚙︎ → Copy share link** puts the whole layout into a URL. Paste it into your class notes; students who open
   it get your layout. **Export/Import JSON** saves layouts as files.

## MIDI mode (no bridge, no Node.js)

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

## Bridge options

```
node bridge/osc-bridge.js [--open] [--no-qr] [--http 8080] [--osc-host 127.0.0.1] [--osc-port 11000] [--listen 11001]
```

- `--osc-host` / `--osc-port`: where OSC is sent (you can also change this in the page's Settings).
- `--listen`: the UDP port for replies. AbletonOSC replies to port 11001.
- `--http`: the port for the web page and WebSocket.
- `--no-qr`: don't print the QR code.

**Classroom note:** anyone on the same network who opens the bridge's address can control that computer's Live
set. That's usually fine in a classroom. Close the bridge when you're done.

## Files

```
index.html, app.js, style.css   the controller (static, works on GitHub Pages)
bridge/osc-bridge.js            the bridge (Node.js, no dependencies)
qr.js                           small QR code generator, shared by the bridge and the page
Start-Bridge-Mac.command        double-click launcher (macOS)
Start-Bridge-Windows.bat        double-click launcher (Windows)
```
