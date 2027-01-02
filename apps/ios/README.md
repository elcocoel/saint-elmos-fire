# Fire for iPhone

Fire's own page from the Mac, on the iPhone: over the same Wi-Fi, or, when away, through a relay the user can
set up ([below](#optional-remote-connection)). No account, no third-party software on the phone.

- **Pairing.** The app scans the QR that Fire shows on the Mac (`firephone://pair?...`, the contract in
  `engine/fire_engine/phone_door.py`). It trusts the Mac by its key alone: the TLS leaf's SubjectPublicKeyInfo must hash
  to the QR's `fp`. No certificate authority or profile is involved. It redeems the single-use ticket (at the QR's
  address, else through the QR's relay) and keeps the pairing in the Keychain (this device only, never backed up).
  Deleting the app ends it: the first start after an install forgets what is left there (`Vault.launched`). An update keeps it.
- **One identity.** The Mac is its key; the phone is its device token. The QR's `h:p` is only a label: it names the
  page's origin (`https://<h>:<p>/`, its cookies and storage) and never changes, wherever the Mac is now.
- **Fire.** The page loads in a WKWebView pinned to the same key, so Fire's own microphone, playback, SSE and `/api/ws`
  work unchanged. Every connection the page opens goes through the app's own CONNECT proxy (`Tunnel.swift`: loopback
  only, CONNECT only for the label), for every pairing, set on the web data store the pairing already uses (the default
  store for pairings made without a relay; a store per key for those with one). The proxy dials the route `Reach` chose
  before it acknowledges CONNECT, and falls back to the next verified route.
- **Routes** (`Reach.swift`). Candidates: the Mac on this Wi-Fi from Bonjour (`_firephone._tcp`, TXT `v=1` and the
  key's first 16 characters), the Mac's `lan` list from its session answer, the last address that verified, the
  label's own address, and the relay (the QR's, or the one the Mac names in its session answer). A route counts only
  after a pinned TLS handshake to the Mac's key and a 200 from `GET /phone/session` with the bearer; URLSession sends
  the bearer only after the pin matched. A candidate on the Wi-Fi that fails the pin is another device: dropped
  quietly. Every candidate is raced at once; a Wi-Fi route wins if it verifies within 300 ms of the relay, else the
  relay, and a Wi-Fi route that verifies later takes the new connections. Wi-Fi routes dial on Wi-Fi or Ethernet only.
  With nothing verified, the page tries only the label's own address and the relay.
- **Learning.** Each session answer (`name`, `lan`, `port`, `relay`) is saved into the pairing in place. A phone paired
  without a relay learns it the first time it reaches the Mac by any route. The label, key, token and web data store
  never change, and learning a route never reloads the page. Older Macs answer without these fields; nothing changes.
- **When it looks.** At launch, on return to the foreground, on every network change, when Bonjour adds or drops the
  Mac, when a connection can't open on the current route or the page meets another key, every 30 s while connected,
  and every 3 s easing to 10 s while not. On a network change, connections on an interface that's gone close at once,
  so the page's own recovery starts without waiting on a TCP timeout.
- **The line.** One line over the page, only when something is wrong for more than 3 s: "Reaching ‹Mac›…" (opening, no
  route yet), "No network.", "Can't reach your computer. Same Wi-Fi?" (no route to the Mac from here: no relay or relay
  down, and the Mac isn't on this Wi-Fi; the app keeps looking and comes back by itself), "Local network is off." with Settings (the
  same, when iOS says it keeps the Wi-Fi from Fire), "‹Mac› is asleep or offline." (the relay answers
  530), "Fire is closed on ‹Mac›." (502), "‹Mac› has a new key. Pair again." (the relay shows another key), and
  "Unpaired" with Pair again. Only those last two offer Forget or Pair again: a network loss never does. The relay's
  status is read with a credential-free GET when its WebSocket fails. Unpaired means 401 `revoked`, or a bare 401 at
  the label's own address. Anywhere else, the relay included, a bare 401 may be an older Mac refusing a label it
  doesn't hold, so it reads as can't reach and the app keeps looking.
  Something full-screen over the page stops the link, and its closing starts it again: the state begins at
  "opening" each time, so the first route that verifies clears the line, the same route as before too (`LineTests`).
- **Labels the system dials itself.** iOS sends loopback and link-local labels (127.x, ::1, 169.254.x) past any proxy,
  in WebKit and URLSession alike; URLSession also skips it for fe80:: and fd00:: labels, and WebKit for fe80:: on some
  iOS versions (`ProxyReachTests`). Such a pairing reaches only its label's own address. Private IPv4 labels, what the
  QR carries on a home Wi-Fi, take every route.
- **The launch screen** (`Splash.swift`). The Mac app's own splash, bundled from `apps/mac/Resources/fire-splash`: the
  same page, prints and focus points, with nothing copied here. The print runs to the screen's edges, behind the clock
  and the island. It wears the theme this device last saw in Fire's page and hands over once the page has painted.
  The system's still before it is `LaunchGround`, the default theme's ground.
- **Without the Mac.** The same page stays. While Fire's page isn't there yet, the line above stands in the launch
  screen's own line, on the print this launch came up with. With no Mac paired it is the pairing screen (`PairScreen.swift`):
  the record print, with the camera in a square in its middle. The page says where its print and line stand
  (`FireSplash.places`); the app only draws what a page can't:
  the camera, the line with its button, and the row under it (Try the demo, Privacy, Contact). Once paired, the same page
  goes on as the launch screen.
- **When pairing doesn't go by itself** (`Eye`, `Phone.words`). One line, on one line of the smallest iPhone
  (`PairingTests`). The camera refused: Settings opens Fire's page there, and the camera is on when the person is back.
  The camera blocked (Screen Time, a company): the line says so. iOS's own question about the local network is waited
  for; refused, the line offers Settings too, and the same code goes on by itself on the way back. A code that isn't
  Fire's, an old one, a computer out of reach: each says so, and the camera keeps reading. A newer code takes the
  place of one still being tried. Paste is for the Simulator.
- **Another computer.** "Can't reach your computer. Same Wi-Fi?" offers Pair, over the page and on the launch screen. It
  opens the pairing screen, with Back in the place of Try the demo. The pairing it has is kept until a new code has paired.
- **The demo** (`DemoScreen.swift`, `demo/`). Fire's own page, from the app itself, on a made-up story: `story.json` holds its
  apps, chats, steps, one question and one approval, and `demo.js` plays it as a small engine: chats go on while one
  watches, a question or an approval can be answered, a chat started, a model chosen, a picture added (it stays in the
  page's memory), a reply heard. `demo_engine.py` runs Fire's engine on the story in a scratch folder, and `record.mjs`
  records its answers into `answers.json`; `demo_engine.py --voice` makes the replies' sound files in `voice/` without a
  sound device. Its computer and its
  project are called Demo, and Pair a phone, wherever Fire has it, is the way out. Nothing leaves the phone. What needs a computer, a microphone or an account is disabled where it stands
  (`AWAY` and `SAID` in `demo.js`). The build copies `apps/fire/dist` into the app (`scripts/demo-page.sh`), so run
  `npm run build` first; record again when the story changes or the page asks the engine something new.
- **The camera over the page.** Take Photo covers Fire's page, and the page's line to the Mac stays open behind it: the
  photo goes up as the camera closes (`CoverTests`). The line ends only when the pairing does.
- **Save to Photos.** iOS's own menu, on a held picture in a page an agent made (`ChatVisuals.tsx`; Fire's own pictures
  open no menu of iOS's). iOS asks with `NSPhotoLibraryAddUsageDescription`, and ends the app if that line is missing
  (`StoreBuildTests`). Fire adds pictures and never reads the library: photos for a chat come through iOS's picker.
- **Forget this Mac.** The home-screen quick action (long-press the icon), or Forget in a new-key line. A new
  `firephone://` link, from the Camera app, a paste or `simctl openurl`, pairs again. For another computer than the one
  paired, whichever way the code came, Fire asks first ("Replace ‹Mac›?"); Cancel leaves everything as it was.
- **The other side hears it** (`Goodbye.swift`, `POST /phone/forget`). Forget, and Replace for the computer it replaces, take the phone off that Mac's list too: a Mac out of
  reach is told when Fire is next open and can reach it, for 30 days. Removed on the Mac, the phone hears it at once
  when Fire is open (the page hears its line to the Mac end, and the app looks), else at its next look, by any route: the Mac's phone door stays on for that, 30 days at most, though no phone is paired
  any more. The line says "Unpaired", the pairing is gone from the Keychain, and the next start is the pairing screen.

## Build and test (headless)

```sh
cd apps/ios && xcodegen          # after changing project.yml; FirePhone.xcodeproj is kept, like apps/mac
xcodebuild -project FirePhone.xcodeproj -scheme FirePhone -destination 'platform=iOS Simulator,name=<sim>' \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= test
xcrun simctl launch <sim> com.dearsaintelmo.fire.phone -silent      # -probe also logs secure context + /api/ws
# Simulator builds only: -offline stands in for a phone with no network; -no-keys for an iPad without a keyboard; -map
# <label>=<address> dials a scratch door on loopback for a private label (loopback labels skip the proxy, see above).
# -eye on|refused|blocked stands in for the camera, -network off for a local network refused, -demo opens the demo.
# Reach logs "FirePhone reach: …".
xcrun simctl openurl <sim> 'firephone://pair?v=1&h=...'             # pairs without a camera
```

The Simulator plays and records through the Mac's own audio devices. In Simulator builds, `-silent` mutes the page's
audio and blocks its microphone, so a proof run makes no sound and never opens the Mac's mic.

**By finger.** `scripts/finger.sh <sim udid>` uses the paired app with a real finger (`finger/`): a name opened by a
double tap or from its menu brings the keyboard, a held finger opens the menu a right-click opens, and moving on closes
it. Run it, on an iPhone and an iPad Simulator, for every change to what a finger opens, holds or drags. A Simulator
booted by `simctl` has a hardware keyboard attached, and then no field shows the on-screen one: a field that takes the
cursor too late for iOS looks right there and is dead on an iPhone. The script detaches it; for a look by hand, do that
first (Simulator, I/O › Keyboard). A browser's touch emulation shows neither.

## Install on an iPhone (Xcode, once)

1. Join the iPhone and the Mac to the same Wi-Fi.
2. Plug the iPhone into the Mac with a cable and unlock it. Tap **Trust This Computer** and enter the passcode.
3. On the Mac, open `apps/ios/FirePhone.xcodeproj` in Xcode. In the toolbar, pick the **FirePhone** scheme and the
   iPhone as the destination.
4. In the **FirePhone** target, open **Signing & Capabilities**. Keep **Automatically manage signing** on, with the team
   already set in `project.yml` (as in apps/mac). Outside that team, pick your own team there and give the app a
   **Bundle Identifier** of your own. If Xcode says there's no account for the team, add its Apple ID in **Xcode →
   Settings → Accounts**. Xcode then registers the iPhone by itself.
5. Press **Run** (⌘R). The first time, Xcode says Developer Mode is off. On the iPhone, go to **Settings → Privacy &
   Security → Developer Mode**, switch it on and tap **Restart**. After the restart, tap **Turn On** and enter the
   passcode. Press **Run** again.
6. Fire opens on the iPhone. Allow the camera.
7. On the Mac, switch on Fire's phone door and show its QR. Point the app at it, or use the iPhone's Camera app, which
   offers to open Fire. Allow **Local Network** when iOS asks. If that first try times out, scan once more. Allow the
   microphone the first time you talk to Fire.

A Development build installed this way runs until its profile expires. If the iPhone stops opening Fire, run it from Xcode again.

## Two kinds of build

One setting, `FIRE_STORE_BUILD` in `project.yml`, and it covers two things: the app's own updates, and notifications with
Fire closed, which Apple gives to the store's signing alone.

| | `NO`, every build unless said otherwise | `YES`, for the App Store |
|---|---|---|
| Updates of its own (`Updates.swift`, the question, the line over the page, `FireUpdatesManifest`) | in it | not in it |
| Notifications (`FirePhone.entitlements`; the switch in Settings, offered by `Notify.swift`) | not in it, but in a Simulator with a made-up address | in it |

Give it on the command line (`xcodebuild … FIRE_STORE_BUILD=YES`); it is `FIRE_STORE` in Swift and in `Info.plist`. The
listening test with its log and the web inspector are in debug builds only, of either kind. `StoreBuildTests` reads the
app as it was built; to run it on a release build, add `-configuration Release ENABLE_TESTABILITY=YES`.

## Notifications with Fire closed

Off until the person turns on "System notifications" in Fire's Settings on the phone, and until then iOS and Apple are
asked nothing. Then the app gets the phone's Apple address and gives it to the paired computer, with each session
(`X-Fire-Notify`); off, Forget, Replace and Remove end it (`Notify.swift`). The computer decides what is worth one
(`engine/fire_engine/phone_notify.py`) and sends it through our server (`services/notify/`). The switch shows only with a
computer that can send.

In a Simulator the address is made up and nobody is asked. Press one without Apple: turn the switch on, then
`xcrun simctl push <device> com.dearsaintelmo.fire.phone <file>` with `{"aps": {"alert": "Finished"}, "number": "<32 hex digits>"}`;
the computer's `state/phone/notify.json` holds the numbers it knows.

## Fire's page on the iPad

The iPad shows Fire's desktop layout (rail, panel, panes), unless its window is narrow enough to count as a phone.

- **The top band.** The space the status bar (and, in a window, the window controls) takes stays the app's own: the
  page sits below it, so nothing of Fire's ever enters it. The app draws it in the theme's bar colour
  (`--surface-card`) with the page's hairline (`--hairline`, `--stroke`) along its bottom, where the app starts
  (`PadEdges.swift`). Both are read from the page and follow its theme and light or dark.
- **The foot.** The web view runs under the bottom safe area. The usage line keeps its desktop look and its hairline
  above it, but sits in that band along the rounded bottom, its start moved in from the corner by the corner radius
  (`--fm-screen-corner`) and its end by twice that, clear of the window's resize grip. On iPadOS 26 the app is a window
  even when it fills the screen (Windowed Apps, maximised): the band holds the resize grip at the bottom right, drawn
  along the window's corner, and nothing in the scene reports it. The radius is read from the scene on iOS 26 (a view
  concentric with the window's corner, `PadEdges.measureCorner`, again whenever the window's size or safe areas
  change): the screen's own in Full Screen Apps or a maximised window (18 on a 12.9-inch, 30 on a 13-inch), the
  window's in a smaller one (32). Before iOS 26 it comes from `Resources/screen-corners.json` (each device family's
  radius by its screen size; the band's height for a screen not listed). The page's side is guarded by
  `tools/test/ipad-edges.test.mts` (in the gate) and the `ipad-edges` e2e suite.
- **Which build.** The web view's user agent ends `FirePhone/1 FireBuild/<CFBundleVersion>`; Settings › Fire updates
  shows it as "Fire for iPad and iPhone · Build N" ("Build 5 or earlier" for an app from before it said). The version
  follows the build (`MARKETING_VERSION` is `0.1.$(CURRENT_PROJECT_VERSION)`), so Settings › General › iPad Storage and
  the App Library show 0.1.N too, without opening Fire.
- **A new build.** When Fire comes to the front (at most every 30 minutes) it reads the updates page's manifest
  (`FIRE_UPDATES_MANIFEST` in `project.yml`; empty turns it off) and, for a higher `bundle-version` of the same app,
  asks "Fire build N is ready". Install starts the over-the-air install, then "Close Fire to finish the update": on
  iOS 26 the install waits until the running app is closed (`Sources/Updates.swift`, `UpdateTests`).

## Fire's page on the phone (first pass, iPhone 13 Pro Max and 13 mini in the Simulator)

One switch says "phone": a touch screen that can't hover, at most 40rem in one direction
(`packages/side-pane/src/phone.ts`). The shell marks the page `html[data-phone]`, and every phone rule keys on that mark.
A Mac's window never matches, at any width.

A folding phone is the iPhone closed and the iPad open: the app says how much room its window has, the page chooses the
layout and the app follows (`Room`, `PageBox.look`). Two things give way there and nowhere else. The screen's curve is one
number (`--fm-curve`), and buttons end before the clock and the camera, where iOS says they are (`SideStrip`). An opened image
is the one window that stands clear of them whole.

- **Safe areas.** The web view runs edge to edge (`.ignoresSafeArea(.container)`). The keyboard's room is the web
  view's own (`Typing.swift`): its bottom follows the keyboard layout guide, so the page shrinks above a docked keyboard
  and keeps its full height under the iPad's floating keyboard (SwiftUI's keyboard region shrank it for that too).
  The page pads itself with `env(safe-area-inset-*)`, and the top bar's colour runs up behind the status bar.
  The window follows the light or dark chosen in Fire, so the clock, the keyboard and the menus match the page.
- **The foot.** The usage strip sits in the safe area under the home indicator: Orca's Compact chips, each provider's
  mark and its headline figure ("54%"). The local models figure, the "Used" label and refresh are not shown there; a tap
  still opens the Usage panel. It is hidden while the keyboard is up.
- **The sheet.** The rail and the side panel are hidden. The panel button at the top left brings them up together, over
  the chat except for one rail's width. Picking a chat, tapping outside, swiping it back toward the left edge, or the
  same button puts the sheet away. It moves with the panel's own fold motion.
- **The top bar.** The bar shows only the chat in view: its tab, then + and the pane's settings. Other tabs and split
  panes are not drawn, and only the focused pane shows. Other chats are reached through the sheet, those of another
  workspace group too: a group's name bar and its outline are not drawn here.
- **The composer.** It always uses Fire's own stacked arrangement, at every phone width: the text field on its own line,
  with the voice controls under it. While the field has the keyboard, the voice controls, the folder line and
  the voice bar above the box step aside; the bar only goes out of sight, and the voice carries on.
- **Typing.** On an iPhone, the message box and the keyboard move as one. A page resized on every frame of the keyboard's
  way redraws a few frames behind it, so for the message box the app holds the page at its full height, tells it where
  the keyboard is going (`fire:typing`) and gives it its new height once the page says it is still. The page carries the
  message box, the voice controls and the chat's words there with one transform
  (`packages/side-pane/src/typing-motion.ts`). The newest words keep their distance to the box; a chat scrolled up keeps
  its place. Other fields, Safari and the iPad are resized as under Safe areas.
- **Closing the keyboard.** There is no system bar with arrows and a checkmark over it, on the iPhone or the iPad
  (`PageView`). On the phone a finger down the chat closes it, once it has gone 16 points, and so does a tap on the chat.
  A tap on a link or a button, and selected text, keep their own meaning.
- **The app's own message box** (on by default). Settings → Daily use → Message box on the phone or iPad turns it off, and
  goes back at once; the draft stays. The app then draws the field, Send, +, the speaking modes and the permission
  (one circle each, a tap or a hold opens the choices in the system's menu; `BoxFold.swift`), how much of the context is
  used (the folded box's own meter, under the words), the model and voice line, Stop and the orb (`BoxDock.swift`,
  `BoxControls.swift`, `BoxPickers.swift`); the page keeps the draft, its
  chat, the voice, the sending and the lists (`packages/composer-voice/src/native-box/`). Both hold the words and tell each
  other only what changed (`TextChange.swift`, `words-link.ts`; one set of cases tests both), so two changes at once both
  stay. The box shows only after both sides have said they know it: an older page or an older app keeps the page's box.
  The app takes a fixed list of words, from the paired page's main frame only (`BoxBridge.swift`). The box
  stands on Apple's glass (iOS 17 to 25: Apple's blur; `-solid` shows that in a Simulator on iOS 26), and the chat runs on
  under it (`AppBox.tsx`, `useUnder`). What stands on the glass is Fire's: the icons, the wheel, Send and Stop come from
  Fire's source through `scripts/fire-look.mjs`, which writes `FireLook.generated.swift`; after a change to one of them run
  it, or `ios-look.test.mts` fails. The colours are the theme's, said by the page, and the letter is the page's file.
  A layout pass in it only places things: one that changed a button, on an iOS that passes the change up, would never end,
  and Fire would be drawn but deaf. Only the box's own visible pieces take a finger; the rest of its view is the page's.
  Both are in `BoxTests`. While the box comes up there is a note on the phone, gone after 4 seconds of running or when
  the app is put away; a start that finds it keeps the page's box that once (`BoxTrial` in `BoxBridge.swift`).
  While the box is in sight a thread sees that the app answers: after 2 seconds of silence the note is up again, after 5
  the app ends itself, so the phone has a report of where it stood (`BoxWatch`; `-stuck` tries it in the Simulator).
  The pasteboard is another process and may never answer, so nothing in the field asks it on the main thread. UIKit does
  by itself, to see whether stickers fit, each time a text view of any app takes the keyboard. `BoxField` keeps it from
  asking twice and says it takes no picture, so there are no stickers; the one time left is iOS's own, and `BoxWatch` is
  there for it.
- **The same box on the iPad.** It stands in the pane the user is in. The page says where that pane is, how wide it is and
  how wide the chat's words are (`place`), and the app keeps the box inside: laid out as on the phone up to 480 points,
  wider with the names written out, never wider than the words. A pane under 320 points keeps the page's box
  (`AppBox.tsx`, `useRoom`). A tap on another pane takes the box there. The keyboard stays up and goes along, since the
  page doesn't take it for as long as a tap lasts (`stay`, `PageView`). The page is resized over the keyboard here, as for
  every field on an iPad; the app tells it whether the keyboard is up, and the box goes to its other place in the keyboard's
  own movement (`PageBox`). While a hold lasts, another finger changes no pane. With a real keyboard the page names the
  keys that are Fire's and the app passes those on (`BoxKeys.swift`, `app-keys.ts`); Shift and Return is a new line. The
  iPad's app answers only a page that says it knows panes: with an older Fire on the computer, the page's box stays.
- **Shortcuts on the page.** An iPhone shows none; an iPad shows them while a real keyboard is attached, which the app says
  (`Keys.swift`). The page decides it in one place (`packages/ui/src/client-platform.ts`, `keysAtHand`).

Still listed: on touch, the chat row's close button doesn't show (close a chat from its tab's ×).

## Optional remote connection

On the Mac hosting Fire, set `FIRE_PHONE_RELAY` to the outer WSS URL, or save that URL as a single line in
`$FIRE_STATE/phone/relay-url`. The URL must end in `/v1`. New QR codes carry it, and the Mac names it in every
session answer, so phones paired before it was set learn it the next time they reach the Mac at home.

While the phone door is on, the WebSocket adapter listens on `127.0.0.1:8852`. Route the tunnel hostname's `/v1` path
to that listener. The app's proxy carries the inner TLS 1.3 connection over WSS, pinned to the Mac's key end to end.
The outer service can observe connection metadata and TLS handshake records. Fire requests, audio, device tokens and
page content travel inside TLS.

To disable the adapter, remove the setting and restart the engine.
