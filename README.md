# Wadswick Padel Scoreboard

A complete padel scoring system that runs entirely on a Raspberry Pi per court: no monthly fees and no cloud server.

* **TV scoreboard** over HDMI, in Wadswick Padel branding (`/display`)
* **4 Flic buttons per court**: players score from the court, and the system knows which end each team is at
* **Coach panel** on any phone, tablet or laptop, with a password login (`/admin`), or hold a court button for 10 s for a login QR code on the TV. It shows the live score with a TV preview and lets the coach override anything, send messages and pictures to the TV, run countdown timers, manage buttons and switch between courts.
* **FIP rules (2026 rulebook)**: Advantage, **Star Point** and Golden Point; tie-breaks, super tie-breaks, mini sets, change-of-ends reminders, service rotation, and set point, match point and break point banners
* **Survives power cuts**: every point is saved to disk, and the match carries on where it left off
* Zero npm dependencies. It needs only Node.js, which Raspberry Pi OS already provides.

Screenshots are in `docs/screenshots/`.

---

## 1. What you need (per court)

| Item | Notes |
|---|---|
| Raspberry Pi 4 or 5 (2 GB+) | A Pi 3B+ works, but slower to boot |
| 16 GB+ microSD, official power supply, micro-HDMI to HDMI cable | |
| TV | Any HDMI TV. Turn off the TV's own sleep timer |
| 4 × Flic 2 buttons | Two at each end of the court |
| Network | Ethernet if possible; Wi-Fi is fine |

**Running cost: £0.** Everything runs on the Pi. Remote coach access is also free through Cloudflare Tunnel (see section 7).

## 2. Prepare each Pi

1. In **Raspberry Pi Imager**, choose *Raspberry Pi OS (64-bit)* **with desktop**.
2. Click the ⚙️ settings and set:
   - hostname `court1` (and `court2` for the other Pi)
   - a username and password
   - Wi-Fi details
   - enable SSH
3. Boot the Pi plugged into the court TV.
4. In your router, give each Pi a **fixed IP** (called "DHCP reservation"). The coach bookmark then never changes.

## 3. Copy the app and install

Copy this folder to the Pi, e.g. with a USB stick, or from a laptop:

```bash
scp -r padel-scoreboard court1.local:~/
```

Then on the Pi (keyboard and terminal, or `ssh court1.local`):

```bash
cd ~/padel-scoreboard
bash scripts/install.sh "Court 1" --flic --hostname court1
sudo reboot
```

For the second Pi, use `"Court 2"` and `--hostname court2`. `--hostname` renames the Pi, so the two courts don't both answer to `pi.local`. After the reboot, the TV opens the scoreboard full screen by itself.

The installer:

* installs Node.js and Chromium
* creates the `padel-scoreboard` service, which starts at boot and restarts itself if it crashes
* sets up the TV kiosk and turns off screen blanking
* with `--flic`, installs Flic's official Linux daemon `flicd`

### Replacing the old scoreboard

If the Pi already has the old scoreboard (`flic.sqlite3` and `input_pi.py` in the home folder), the installer does the following automatically:

* **keeps the Flic pairings.** It copies `~/flic.sqlite3` and reuses `~/flicd`, so the buttons don't need pairing again.
* **copies the button layout.** The old "left" button becomes End 1 and "right" becomes End 2. If they come out the wrong way round, swap them in the Buttons tab.
* **switches the old scoreboard off.** It disables the old service and autostart. Nothing is deleted, so you can switch it back on if needed.

The old file only maps two buttons per court. Pair any extra buttons in the Buttons tab.

## 4. Flic buttons

> If a button was ever paired with the Flic phone app or a Flic Hub, **remove it there first**. A Flic can only belong to one device. The first pairing needs internet: Flic verifies the button once.

1. Open the coach panel, go to **Buttons**, and tap **Pair a new button**.
2. **Hold** the new button for about 7 seconds until it flashes. It then appears as "Paired but not assigned".
3. Press the button to see which entry flashes. Choose what it does and tap **Assign**.

**Recommended layout:** two buttons at each end of the court, on the back glass, left and right.

| Button | Set to |
|---|---|
| End 1 left, End 1 right | **End 1 — point for team at this end** |
| End 2 left, End 2 right | **End 2 — point for team at this end** |

Because the buttons belong to *ends* rather than teams, players always press the button nearest them. The scoreboard tracks the official change of ends and works out which team scored. If your coach prefers fixed buttons (e.g. a button in each player's pocket), use *Always Team A* or *Always Team B* instead.

**What players do** (all four buttons behave the same):

| | On the mode-select screen | During a match |
|---|---|---|
| **Press** | scroll the menu | point to the team at that end |
| **Double-press** (2nd press within 0.6 s) | select (step 1: game mode → step 2: 40–40 rule → step 3: change of ends → start) | undo last point |
| **Hold** (1 s) | back to the mode-select screen, from anywhere | back to the mode-select screen, from anywhere |
| **Hold 10 s** | coach-login QR code on the TV | coach-login QR code on the TV |

* **Hold for 10 seconds (coaches):** the TV shows a **coach-login QR code** for 60 seconds. Scanning it opens the coach panel, which asks for the coach password. The QR code closes as soon as the coach logs in, or on any button press. It works even when the buttons are locked. It can also be shown from *Settings → Show coach-login QR on the TV now*.
* **Hold mid-match:** the match is kept. The coach panel shows **Resume that match**, so an accidental hold loses nothing.
* **Press timing:** the scoreboard times the presses itself, which is how the 0.6 s window is exact. A single press therefore scores about 0.6 s after the press, once it is certain it wasn't the first half of a double.
* **Pop-up screens clear themselves:** "SET WON!" after 5 s (it also shows *Change ends* when due), "CHANGE ENDS" after 5 s, and "MATCH WON!" stays up for 5 minutes (with a countdown), then the TV goes back to the home screen by itself. Holding any button goes home straight away. A press during "SET WON!" scores the next point and clears it straight away. The times can be changed in *Settings*.
* **Adjusting:** the double-press window, hold time and whether the menu asks for the 40–40 rule and the change of ends are all under *Buttons → What the presses do*.
* **Flic Hub users:** a Flic Hub uses its own timing for double and hold.

**Range:** the Pi's Bluetooth has to reach both ends of a 20 m court through glass. Mount the Pi near the middle of the court side if you can. If presses ever go missing, there are two fixes:

* Add a USB Bluetooth adapter with an aerial, and change `-h hci0` to `-h hci1` in `/etc/systemd/system/flicd.service`.
* Use a **Flic Hub LR**. On the Hub, set each button's action to *Internet Request (GET)* using the URLs shown on the Buttons tab. No Pi Bluetooth is needed in that setup.

Use **Buttons → Test without buttons** to try everything before the buttons arrive.

### Players set up by QR code (optional)

Turn this on or off under **Settings → Players set up by QR code**. When it's on, the TV home screen shows a QR code next to the mode menu. Players scan it and can:

* pick the game mode and the 40–40 rule
* type their team and player names
* choose who serves first
* tap **Start match**

Everything they pick shows **live on the TV** as they go: a "Setting up on a phone" card with the team names, who serves first, the game mode and the 40–40 rule. Choices made with the court buttons show on the phone too.

**The phone is also a remote.** At the top of the page are two big buttons, one for each end, that work exactly like the court buttons: press for a point (or the next menu option), double-press to undo (or choose), hold to go back to the home screen. There are also plain **Undo** and **Home screen** buttons. A phone stays a remote for 4 hours after scanning.

A few safeguards:

* The QR code carries a 4-character **court code**. It changes after every match and every 30 minutes, so only people at the court can start a match.
* Players can't replace a match that is in progress. A button hold ends it first.
* If the coach has locked the buttons, phone set-up is refused too.

The court buttons work exactly as before whether this is on or off.

Phones need to reach the Pi:

* **Venue Wi-Fi:** works with no extra setup.
* **Mobile data:** set up Cloudflare Tunnel (section 7) and enter the court's public address in that same Settings card.

## 5. Points matches (Americano / Mexicano style) and custom set-ups

* **24 Points / 32 Points** on the TV menu: every rally is a point. The match ends when that many points have been played in total (e.g. 15–9 or 12–12). The serve passes every 4 points.
* **Coach panel → Match → Advanced rules → Match type** covers anything else:
  * points to any total (16, 21, 24, 32…), with "one more point decides" if level
  * first to N points
  * a **timed** match: a countdown shows on the TV, and the match ends at the score when time runs out
  * normal games and sets with any games per set, e.g. "first to 4 games" with golden point
* **Final scores:** the Live tab shows every court's score, plus the final score (e.g. *FINAL 15–9*) when a match ends. *Display → Results on this court* keeps a list of finished matches with times.

### Americano / Mexicano sessions: load the matches at the start

Use the coach panel's **Matches** tab:

1. Choose how each match is played: points in total (e.g. 24), first to N, or timed.
2. Type or paste each court's matches in order, one per line, e.g. `Tom & Jess v Sam & Alex`. The first team serves first; put a `*` in front of the other team to change that.
3. Tap **Load matches onto the courts**. With the courts linked, both courts load from one panel.

Each TV then shows the **next match ready to go**: both teams' names, who serves first, the match number (e.g. *Match 3 of 8*) and the next two matches.

* **Press** any court button to start the match.
* **Double-press** to swap who serves first.
* **When a match ends**, its score is saved against that match number. The result shows for 15 seconds, then the next match is ready.
* **When all matches are played**, the TV shows the results. A **hold** closes the list.

The coach can start any match early, skip one, swap the server, type or correct a score, and **Copy results** to paste elsewhere.

## 6. Two courts, one coach panel

Each Pi is fully independent; if one fails, the other carries on. To link them, go to **Settings → Other courts** on Court 1 and add Court 2's address (e.g. `http://192.168.1.52:8080`) **with Court 2's coach password**. Do the same on Court 2 if you like. Once linked:

* **One login controls both courts:** the court menu at the top of the panel switches between them without logging in again. That includes the TV preview, scores, overrides, messages, timers, buttons and settings.
* **Each court's score shows on the Live tab.**

The link goes through the Pi you logged into, so it also works over Cloudflare Tunnel. If you add the other court without a password, you only see its score, and "Open ↗" takes you to its own login.

## 7. Coach access

**At the venue (same Wi-Fi):** open `http://court1.local:8080/admin`, or use the IP address shown on the Settings tab. Log in with the coach password; the default is **1234**, so change it in Settings to a proper password (letters and numbers are fine). Or hold any court button for 10 seconds and scan the QR code on the TV. Then use *Add to Home Screen* and it behaves like an app.

**From anywhere, free, with no router changes:** use **Cloudflare Tunnel**. Cloudflare's Zero Trust free plan covers up to 50 users and can be used by a business.

1. Create a free Cloudflare account and add a domain. A subdomain of a domain you own works, e.g. `scores.wadswick.co.uk`, or buy a cheap domain for around £10 a year.
2. Go to **Zero Trust → Networks → Tunnels → Create a tunnel (Cloudflared)**. Copy the *Debian / arm64* install command and run it on the Court 1 Pi. It installs as a service and survives reboots.
3. Add a **Public hostname**, e.g. `court1.scores.wadswick.co.uk` pointing to `http://localhost:8080`.
4. Repeat on the Court 2 Pi.
5. Optional, recommended: add a **Cloudflare Access** application on `/admin` so coaches must also enter a one-time code sent to their email.
6. If you use the HTTPS addresses, enter *those* in *Other courts* as well.

Don't port-forward 8080 on your router.

*Tailscale is another easy option. Its free plan is for non-commercial use only, so a venue would need a paid plan.*

## 8. Coach panel tour

* **Live:** TV preview, score, big +1 buttons, undo/redo, swap ends, lock the buttons (e.g. during coaching), and the other court's score.
* **Match:** start a match with any mode, team and player names, first server, starting ends and advanced rules. Also the **override** panel: change points, games and completed sets, who serves, partner order and ends; start or cancel a tie-break; change the 40–40 rule mid-match; end or resume the match; rename players live.
* **Display:** choose what the TV shows (Auto / Scoreboard / Mode select / Logo / Off). You can also send a **message** (full screen, or a banner over the score) with an optional **picture** for sponsors or drills, set a **countdown timer** (in the corner or full screen), and see the court's match history.
* **Buttons:** pair, assign, battery level, last press, simulator, gesture settings and Flic Hub URLs.
* **Settings:** court and venue names, footer, default mode, screen timings, players' QR set-up on/off, coach password, and other courts.

## 9. Scoring rules: cross-referenced with the FIP *Rules of Padel* (applies from 1 Jan 2026)

| Rule | What the scoreboard does |
|---|---|
| Points 0 / 15 / 30 / 40 / game | ✓ |
| **Option 1, Advantage:** from 40–40, win two points in a row | Shows DEUCE, then ADVANTAGE · team |
| **Option 2, Star Point:** Deuce 1 → Advantage 1 → Deuce 2 → Advantage 2 → Deuce 3 = one deciding **Star Point**; the receiving pair chooses the side | Shows DEUCE 1/2, ADVANTAGE 1/2, then STAR POINT · *Receivers choose side* |
| **Option 3, Golden Point:** at 40–40 one deciding point; the receivers choose the side | Shows GOLDEN POINT · *Receivers choose side* |
| Set to 6 games, 2-game margin (7–5), tie-break at 6–6 recorded as 7–6 | ✓ (the loser's tie-break points are shown small, like 7–6⁵) |
| Tie-break: first to 7 with a 2-point margin. The player due serves 1 point from the right, then each player serves 2 in turn | ✓ (the serve indicator follows it point by point) |
| Next set after a tie-break is started by the pair that did *not* start serving the tie-break | ✓ |
| Deciding set may be played without a tie-break | *Advanced → Deciding set: Full set, no tie-break* |
| Super tie-break to 10, or tie-break to 7, replacing the deciding set | *Best of 3 + STB* mode, or *Advanced → Deciding set* |
| Four-game mini sets, tie-break at 4–4 | *Mini Sets* mode |
| Change ends after the 1st, 3rd and every odd game of each set, and every 6 points in a tie-break | "CHANGE ENDS" notice on the TV. The End buttons swap teams automatically |
| Service order: alternates A1, B1, A2, B2; can be re-chosen at the start of each set | Automatic. The coach can set the server or swap partner order on the override panel |
| Errors in ends or serve are corrected when found; points already played stand | Override → *Swap ends* or *Serving now*. Points are kept |

**Other modes:** *Best of 5*, *One Set*, *Tie-Break to 7*, *Super Tie-Break to 10*, *24 / 32 Points* (Americano / Mexicano style, section 5), and *Open Play* (sets of 6 with no match end, for coaching sessions).

**Banners:** SET POINT, MATCH POINT and BREAK POINT are worked out by simulating the next point, so they are always correct for the mode in use.

### Adverts (off by default)

In the coach panel, go to **Display → Adverts**. Add photos or videos (MP4 works best; up to 500 MB each), switch adverts **On**, and tick when they should appear:

* after every game, at each change of ends, at the end of each set, and/or at the end of the match
* on the home screen every few minutes while the court is free

Adverts play full screen in turn, after the "Set won" or "Change ends" card has shown. Photos stay up for the time you set (10 seconds by default). Videos play to the end, up to the longest length you set. **Any court button press closes an advert straight away and still counts**, so play is never held up. Each advert can be paused, reordered, deleted or shown right now, and there's a **Stop advert** button. Video sound is off unless you switch it on.

## 10. Everyday care

* **Settings, match state and results** are in `data/`. Back up that folder; nothing else changes.
* **Online updates:** new versions are published to the GitHub repository CGTHESPARK/wadswickpadel. In **Settings → Software update**, set the update source (it is already set to `CGTHESPARK/wadswickpadel`). Then **Check for updates → Install update**, or switch on automatic updates, which install overnight (1–5 am) when no match is being played. The Pi needs internet for this.
* **Updating from a file:** in the coach panel, go to **Settings → Software update**, choose the new `wadswick-padel-scoreboard.zip` and tap **Update this court**. Settings, buttons and results are kept, and the scoreboard restarts by itself in about 10 seconds. Do it once per court. You can also copy the new files over the old folder (keep `data/`) and run `bash scripts/update.sh`.
* **Change of ends:** choose it when setting up a match: after odd games (the FIP rule), after each set, or never; points matches can change every few points. The TV swaps sides at each change, so each pair's score stays on their side of the court, and the buttons follow the players. In **Settings → TV sides**, say whether End 1 is on the left or right of the TV, or keep Team 1 fixed on the left.
* **Sounds:** in **Display → Sounds**, pick one of four sounds (or Off) for each point, game won, set won, match won, change of ends, referee call and undo, and set the volume. They play through the TV speakers over HDMI. All are off until you pick one.
* **Referee:** the coach panel's **Ref** tab has a big button for each team (adds a point) and calls such as In, Out, Let, Fault and Second serve. A call shows on the TV for about 2.5 seconds and changes nothing else.
* **Matches left behind:** if nobody scores for 3 minutes, the scoreboard shows a "New match?" card: hold any button for 1 second, or scan the QR code. If nobody scores for 20 minutes, it goes back to the home screen by itself (change this, or switch it off with 0, in Settings). The winner screen shows the same QR code. The coach can still resume a match that was cleared this way.
* **Power cuts:** when the Pi powers back up, the TV starts on the home screen. A match that was being played is kept on hold, and the coach can resume it from the Live tab. A software restart (for example after an update) carries on with the match as it was.
* **Logo:** the logo is cut from the mockup. Replace `public/assets/logo.png` with the original high-resolution file (a transparent PNG is best).
* **Logs:** `journalctl -u padel-scoreboard -f` and `journalctl -u flicd -f`

## 11. Troubleshooting

| Problem | Fix |
|---|---|
| TV shows "Reconnecting…" | Run `sudo systemctl status padel-scoreboard`. It restarts itself within 2 seconds |
| "flicd not running" on the Buttons tab | Run `sudo systemctl status flicd`. Check that Bluetooth is enabled in `raspi-config` and that `bluetooth.service` is disabled |
| A button does nothing | Check that it is assigned, that *Lock buttons* is off, and the battery % on the Buttons tab |
| Wrong team scored | Double-press to undo. If the ends are wrong, use Live → *Swap ends* |
| Screen goes black after a while | Turn off the TV's own eco/sleep mode, and run `sudo raspi-config` → Display → Screen blanking → No |
| Forgot the coach password | Edit `adminPin` in `data/config.json` on the Pi, then run `bash scripts/update.sh` |

## 12. For developers

```bash
node server.js                     # http://localhost:8080/display and /admin
npm test                           # rule tests + end-to-end + two-court checks (mock Flic daemon) incl. 0.6 s double-press timing (mock Flic daemon)
node tools/mock-flicd.js           # fake Flic daemon: type 1-4 (press), d1 (double), h1 (hold)
```

* `lib/engine.js`: the scoring rules. Pure functions that also run in the browser.
* `lib/flic.js`: the flicd protocol client.
* `lib/gestures.js`: press / double-press / hold timing.
* `public/play.html`: the players' QR set-up page. `public/vendor/qrcode.js` is the QR generator (MIT, Kazuhiko Arase).
* `server.js`: HTTP server, live stream (Server-Sent Events), auth, buttons and persistence.
* `public/`: TV display and coach panel.

## CCTV replay (UniFi Protect)

The Ref tab can show **Replay** buttons that play the last 10–30 seconds from the court's camera **on the phone** (with *Play again* and *Slow motion*) or **full-screen on the TV** with a REPLAY label. The TV goes back to the score when the clip ends, when *Stop TV replay* is tapped, or when the next point is scored.

Set up once per court in **Settings → CCTV replay**:
1. On the UniFi console, create a **local** user (not a UI.com account) with **view-only** access to Protect.
2. Enter the console's address (e.g. `192.168.24.1`), that username and password, and tap **Save and find cameras**.
3. Choose the camera over this court. Pick a default length and quality (Medium is a good balance).

A few seconds after every point, the scoreboard quietly fetches the last 30 seconds from Protect, so Replay starts almost instantly and ends at the moment the point was scored (switch this off with *Get the replay ready after every point*). If there is no fresh clip, it is fetched when Replay is pressed. Protect must be recording that camera. The password is stored only on this court's Pi and is never shown in the coach panel.

**Replay shows black on the TV but works on phones?** The camera is recording in H.265 (UniFi Protect's *Enhanced Encoding*). Phones can play it but the TV's browser can't. In Protect, open each court camera → Settings → turn **Enhanced Encoding** off. Footage recorded after that plays on the TV. Settings → CCTV replay shows which format the last clip was in.
