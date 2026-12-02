# Scare Mode (PC-free)

Four web pages, no PC. Every device opens the same site with the same **room code** (one per machine, e.g. `table3`).

| Device | Page | What it does |
|---|---|---|
| Backbox phone/iPod facing the player | `face.html?room=table3` | Streams the front camera and reads the Polar Verity Sense over Bluetooth |
| Phone/iPod over the playfield | `field.html?room=table3` | Streams the back camera |
| Your own phone | `control.html?room=table3` | Start/end games, player names, up next, prizes, CSV export |
| OptiSigns player on the TV | `display.html?room=table3` | The big screen: both cameras, live heartbeat, Most Scared / Ice Cold boards |
| Players' own phones | `play.html?room=table3` | Players pick their name, start their own game, tap done when they drain, or join the Up next line. The TV shows a QR code for it between games |

| OBS on a computer (for YouTube) | `display.html?room=table3&viewer=1` | A copy of the TV screen for streaming. It does not take over the TV |

`index.html` is a picker that builds these links for you.

## Night-of setup
1. **TV:** in OptiSigns add a *Web Page* app with `https://<your-site>/display.html?room=table3`.
2. **Playfield phone:** open `field.html`, allow the camera, point it at the flippers.
3. **Face phone:** open `face.html`, allow the camera, tap **Connect armband**, pick the Verity Sense.
   - Android: use Chrome.
   - iPhone / iPod touch: Safari can't do Bluetooth, so open the page in the free **Bluefy** browser from the App Store. (The playfield phone is fine in plain Safari.)
4. **Your phone:** open `control.html`. All four status pills should go green. Type a name + initials, **Start game**, then **End game & save** when they drain.

## Player check-in (no operator needed)
- Add the entrants on the control page and tap **Save entrants**. The list is stored on the TV, so every player's phone sees it.
- Between games the TV shows a **Scan to play** QR code. Players scan it, tap their name (or type it if they're not listed), and tap **Start turn** when it's their ball, **Stop turn** when it drains. Players rotate every ball: the next player's **Start turn** also saves the previous turn if it's still running.
- A player's turns (balls) within 15 minutes of each other add up to one game on the boards: peak is their highest heartbeat across all their balls. Change the window with `&turngap=20` (minutes) on the TV link.
- If a game is running, players can tap **Put me up next**. Starting a turn takes that player off the Up next line.
- The control page still works for everything.
- Hide the QR code with `&qr=0` on the TV link. The stream viewer hides it unless you add `&qr=1`.

## Tips
- Set phones to **Auto-Lock: Never** and plug them in. On iOS, Guided Access stops anyone leaving the page. The pages also try to keep the screen awake and restart the camera if iOS stops it.
- Put the Verity Sense in heart-rate (not recording) mode and keep it close to the face phone.
- Scores: each game records peak, low and average BPM. Most Scared = highest peak; Ice Cold = lowest peak.
- A "scare" flash fires when heart rate jumps 15+ BPM within 12 seconds.
- Games are saved on the TV page and backed up on the control phone; if the TV is wiped the control phone restores them. Use **Download CSV** at the end of the night.
- **Demo heartbeat** on the face page and **Test scare flash** on control let you test without a band.
- Needs internet at the venue only to introduce the devices to each other (free PeerJS service); video then goes directly between devices on your Wi-Fi.

## Streaming to YouTube (OBS)
Add a **Browser** source in OBS with `https://<your-site>/display.html?room=table3&viewer=1`, width **1920**, height **1080**. The real TV keeps working as normal.
- The viewer gets names, scores and heartbeat from the TV, and video straight from the two camera phones (each phone then sends a second copy of its camera, at the same low bitrate).
- The camera phones show a **Stream** pill that turns green while a viewer is open.
- Only one viewer per room. Never open the plain `display.html` link in OBS: that would take the room from the TV.
