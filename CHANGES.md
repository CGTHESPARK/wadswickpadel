# What's new

## 1.12.1
- TV replay: if the TV can't show the clip it goes back to the score after a few seconds instead of staying black, and the Ref tab says why. Cameras recording in H.265 (UniFi 'Enhanced Encoding') play on phones but not on the TV — turn Enhanced Encoding off for the court cameras.

## 1.12.0
- Faster replay: the last 30 seconds are got ready in the background a few seconds after every point, so Replay starts almost instantly and ends at the moment the point was scored. The TV shows 'Replay coming up…' while it loads. Settings → CCTV replay shows how long UniFi takes per clip.

## 1.11.0
- Replay has two buttons on the Ref tab: On phone, or On TV (full-screen with a REPLAY label). The TV goes back to the score when the clip ends, when the ref taps Stop TV replay, or when the next point is scored.

## 1.10.0
- New TV home screen: one big option in the middle, with the previous and next ones greyed out either side, for every step (game mode, 40–40 rule, change of ends). Step number, the choices made so far, and big Press / Double-press / Hold instructions.
- Bigger in-game text: player names, serving tag, sets and games, the set-by-set panel, change ends, set won and the New match card. Logo, tagline and footer stay small.

## 1.9.1
- Ref tab: Replay now sits below the Calls

## 1.9.0
- CCTV replay: a Replay button on the Ref tab plays the last 10, 15, 20 or 30 seconds from the court's UniFi Protect camera on the coach's phone, with play again and slow motion. Off until set up in Settings → CCTV replay.

## 1.8.0
- New step 3 on the TV menu: players choose how often to change ends with the buttons (odd games, each set or never; every 6 or 8 points for points matches). The club default is picked first. Can be switched off in Settings → Buttons.

## 1.7.2
- Louder sounds: the volume slider now goes to 200% (boost), and the Pi's own sound output is set to full at start-up

## 1.7.1
- Fix: sounds play only on the court TV, not on the phone showing the coach panel

## 1.7.0
- Sounds through the TV (off by default): each point, game won, set won, match won, change of ends, referee call and undo, with four sounds to choose from for each, and a volume control (Display → Sounds)

## 1.6.0
- Court 1 (192.168.24.198) and Court 2 (192.168.24.199) now link to each other by themselves: log in to either and switch courts from the menu at the top. If the router gives a court a new address, it's found again by name

## 1.5.3
- Ref tab: calls are now under the team buttons, Who's serving at the bottom
- Ref tab shows whether the TV screen is connected and up to date, with a Reload the TV screen button

## 1.5.2
- Safe to put on the internet with a domain (Cloudflare Tunnel): visitors through the tunnel always need the coach password

## 1.5.1
- Fix: after an update the TV now reloads itself, so new features (like referee calls) show without a restart
- Ref tab: big, simple "Who's serving?" buttons for each player
- The home screen no longer shows the last match's score

## 1.5.0
- Choose how often to change ends when setting up a match (after odd games, after each set, never; points matches every few points), on the coach panel and the players' phone
- The TV swaps sides at each change of ends, so each pair's score stays on their side of the court, and the buttons follow (set which side of the TV End 1 is in Settings)
- New Ref tab: tap a team to give them a point, and tap a call (In, Out, Let, Fault, Second serve and more) to show it on the TV for a few seconds
- Fix: changing who serves now sticks in points matches (Americano), instead of jumping back on the next point

## 1.4.0
- A match left with no points for 20 minutes goes back to the home screen by itself (change or switch off in Settings); the coach can still resume it
- After 3 minutes without a point, the scoreboard shows "New match? Hold any button for 1 second, or scan" with a QR code
- The winner screen also shows the QR code for the next group

## 1.3.5
- With an end-of-match advert switched on, the winner screen shows for 5 seconds, then the advert, then the home screen

## 1.3.4
- The TV no longer shows "Match on hold"; the coach can still resume a match from the coach panel

## 1.3.3
- Fix: the TV scoreboard not opening by itself after an update

## 1.3.2
- Phones work as a court remote (same as the buttons), and set-up on a phone shows live on the TV
- Full-screen adverts (photo or video) at the end of a game, set, change of ends or match (off by default)
- Online updates from the coach panel (Settings → Software update), optional overnight auto-update
- A power cut returns the TV to the home screen; a match in progress is kept on hold
