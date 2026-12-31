"""Which e2e suites a change needs ("test only what changed").

    .venv/bin/python apps/fire/tests/e2e/suites_for.py --base <ref>        # the diff from <ref>, plus untracked files
    .venv/bin/python apps/fire/tests/e2e/suites_for.py <file> …            # these files
    .venv/bin/python apps/fire/tests/e2e/suites_for.py --all               # a go-live bundle: everything
    … --commands                                                           # the pytest lines to run, one per suite

Unit tests: only those of what changed: a package's or app's own test folder, the engine tests that
name a changed engine module, a changed test file itself; the lift check and the voice-web tests only for the lift; the
names check always (it takes a tenth of a second). The whole suites run now and then (`--all`), e.g. before a full release.
The e2e suites run only when a changed file's rule names them, and Fire's main suite (test_e2e.py) runs only the
browser_e2e scenarios the rules name, through FIRE_E2E_SCENARIOS. The long "count to one hundred" scenarios
(COUNT_SCENARIOS: stop, steer, queue, queue_keys) come only with queue, turn, stop or steer code (COUNT_CODE) or the
harness. A file that no rule knows runs its own unit tests and the load scenario, and the output names it, so a rule can
be added when it needs more; docs alone run nothing but the names check. Ports and builds are the caller's (each suite's own
*_PORT setting and FIRE_WEB_DIST), as before.

Another app on this engine keeps its suites in its own apps/<app>/tests/e2e/suites.json; a rule picks them by role
(APP_DOOR, APP_CHAT), and a checkout without such an app has none.
"""

from __future__ import annotations

import argparse
import fnmatch
import json
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]

#: The whole unit suites (`--all`, a file that touches the build, or a change to the engine tests' shared harness).
UNIT = ("server tests", "web tests", "voice-web tests", "server lift", "web lift")
#: Always: the names and home-paths check, then the publication boundary (.publication-boundary).
NAMES_CHECK = "node tools/check-generic.mjs && node tools/check-boundary.mjs"
#: The page tests' runner, as the root package.json "test" script runs it.
# the lift check, in a checkout that has it (it compares with the original source, which is private)
LIFT_CHECK = ["npm run check:lift"] if (ROOT / "packages/composer-voice/lift/tools/check_lift.mjs").exists() else []
PAGE_TESTS = ('NODE_OPTIONS="$NODE_OPTIONS --require ./packages/composer-voice/lift/test/register-css.cjs '
              '--max-old-space-size=1024" npx tsx --tsconfig tsconfig.json --test --test-concurrency=1')


@dataclass(frozen=True)
class Suite:
    path: str
    what: str


SUITES: dict[str, Suite] = {
    "composer-menu": Suite("apps/fire/tests/e2e/test_composer_menu.py", "the list over the message box while the user types (\"/\" commands, \"@\" files): the box's edges, one row height, descriptions at one place, the chosen row in view, every key, an Orca chat's modes; wide, a narrow pane, a phone, light and dark, in Chromium and WebKit"),
    "composer-block": Suite("apps/fire/tests/e2e/test_composer_block.py", "the composer block: no overlaps, collapses in order, the folded meter clears Send, STOP never covers text; input mode while working"),
    "fire-e2e": Suite("apps/fire/tests/e2e/test_e2e.py", "Fire's page and engine, scenario by scenario (browser_e2e.mjs)"),
    "two-door": Suite("apps/fire/tests/e2e/test_two_doors.py", "two Fire doors: the mic lease, panes, the split drag"),
    "replay": Suite("apps/fire/tests/e2e/test_speech_replay.py", "speak a reply, list it, replay it"),
    "voice-carry": Suite("apps/fire/tests/e2e/test_voice_carry.py", "a chat change keeps the voice state; one-word noise"),
    "voice-id-press": Suite("apps/fire/tests/e2e/test_voice_id_press.py", "Voice ID pressed on and off leaves the reply, the microphone and the connection alone"),
    "voice-input": Suite("apps/fire/tests/e2e/test_voice_input.py",
                         "a click on another pane mid-sentence: the whole sentence goes where it began, then the voice "
                         "moves; the clicked pane's orb stays idle until it does; muted mid-sentence, the words wait at "
                         "the live edge (Send, Discard) or join the next message"),
    "voice-floor": Suite("apps/fire/tests/e2e/test_voice_floor.py", "never speak over the person"),
    "ptt-hold": Suite("apps/fire/tests/e2e/test_ptt_long_hold.py",
                      "a 45 s Push-to-Talk hold over a reply: all of it sent, the reply waits for the release"),
    "chatterbox": Suite("apps/fire/tests/e2e/test_chatterbox.py", "the Chatterbox voice box"),
    "voice-engines": Suite("apps/fire/tests/e2e/test_voice_engines.py",
                           "VoxCPM2, KittenTTS 2 mini and Fish Drama 3: a spoken reply each, Replay, a sample"),
    "agency": Suite("apps/fire/tests/e2e/test_agency.py", "Agent Agency: an agent operates the window (surface)"),
    "mcp-confirm": Suite("apps/fire/tests/e2e/test_mcp_confirm.py", "MCP confirmations name the server and destination alongside the configuration scope"),
    "spacing": Suite("apps/fire/tests/e2e/test_spacing_rhythm.py", "every repeated layout keeps its rhythm: Settings, menus, windows, side panel, first run, bot page, file list, in Chromium and WebKit, light and dark"),
    "squeeze": Suite("apps/fire/tests/e2e/test_squeeze.py", "no text squeezed beside a control, cut off or run over its neighbour: every notice, menu, window, settings screen, setup, Voice settings and Orca's places, on a desktop, a small window and a phone, as they are and with the longest text they may carry (no tokens)"),
    "settings-ownership": Suite("apps/fire/tests/e2e/test_settings_ownership.py", "Settings uses setup's surface and controls, keeps its frame, and names the owner; every settings screen (Fire's, each app's, a bot's) is drawn alike, wide and on a phone"),
    "model-places": Suite("apps/fire/tests/e2e/test_model_places.py", "every place that chooses a model draws the message box's picker: the same fonts, sizes, gaps and colours, light and dark, wide and on a phone, and what is chosen there lands"),
    "choice-cards": Suite("apps/fire/tests/e2e/test_choice_cards.py", "one of a few with a comment each (Quality, the English listener, the voice engines, what a hand-off carries) is setup's card in every place: the same fonts, sizes and gaps, words and button centred, light and dark, wide and on a phone, and a press lands"),
    "updating-line": Suite("apps/fire/tests/e2e/test_updating_line.py", "applying an update: one line, \"Updating, back in a moment\", in the window's centre until the new page; a failed apply gives way to its error; in Chromium and WebKit, light and dark (toy app, no tokens)"),
    "report": Suite("apps/fire/tests/e2e/test_report.py", "the report about Fire: an agent opens it filled in, the person reads all of it, sends it; a stand-in inbox; Chromium, light and dark, 1440, 760 and 390; its window whole in WebKit too, on a phone, a tablet and a laptop (toy app, no tokens)"),
    "release-row": Suite("apps/fire/tests/e2e/test_release_row.py", "which Fire this is and what waits: Settings' version row and the rail's update link for the Mac, Windows and Linux app and one too old to replace itself, Check, Release notes, the internet off; in Chromium, light and dark, wide and 390 (toy app, no tokens)"),
    "opening": Suite("apps/fire/tests/e2e/test_opening.py", "Fire opens on its splash until the chat on screen works: nothing connected, an app and Orca that take 15 s, two apps, one that can't, one that never answers, one that drops and returns (a stand-in shell, toy apps, no tokens)"),
    "voice-download": Suite("apps/fire/tests/e2e/test_voice_download.py", "the voice's download in the downloads pill: how far, checking, ready only once the picked voice's check passed, seen once, Retry (the real queue over a played clock, toy app, no model, no sound, no tokens)"),
    "splash-dots": Suite("apps/fire/tests/e2e/test_splash_dots.py", "the launch screen's three dots while Fire waits: on \"Starting\" and \"Connecting to …\" only, centred with the words, which stand still; none with a share, an error or buttons; still with reduced motion; in Chromium and WebKit, wide and narrow, light and dark (no engine, no tokens)"),
    "splash-art": Suite("apps/fire/tests/e2e/test_splash_art.py", "the launch screen's eight prints: the theme's accent where the ink is, the theme's background where a print is clear, the two files adding up to the print; in Chromium and WebKit, every theme, light and dark (no engine, no tokens)"),
    "older-chats": Suite("apps/fire/tests/e2e/test_older_chats_page.py", "an app with 100,000 old chats on the real page: the newest first, older ones on a scroll, one found by its words, and it is a chat like any other (made-up apps, no tokens)"),
    "no-orca": Suite("apps/fire/tests/e2e/test_no_orca.py", "Fire without Orca: starts clean, another app's chat works (toy app, no tokens)"),
    "plain-setup": Suite("apps/fire/tests/e2e/test_plain_setup.py", "alpha's one setup page: apps found, a sign-in, none found, connecting, connected; then Connect and Done on a fresh install: no chat, no message, the microphone off (toy app, no tokens)"),
    "themes": Suite("apps/fire/tests/e2e/test_themes.py", "the themes the user makes: a theme made, made metallic and undone in Fire and seen in another app's door; a hundred chats started and laid out, one undo (toy app, no tokens)"),
    "theme-choice": Suite("apps/fire/tests/e2e/test_theme_choice.py", "the chosen theme is kept with 40 and 100 made themes: a reload from the first frame, a window and a phone following each other, a choice made before the update, a theme whose file is gone; in Chromium and WebKit (toy app, no tokens)"),
    "selection": Suite("apps/fire/tests/e2e/test_selection.py", "selected text is seen: a drag across a reply in every theme (the roster's and the made ones), light and dark, a made theme's old shared copy compiled again at boot, the token unset, the composer; in Chromium and WebKit (toy app, no tokens)"),
    "approvals": Suite("apps/fire/tests/e2e/test_approvals_are_yours.py", "an approval is the user's: an agent's window tool and its token answer none, its own or another chat's, nor turn off asking; the user answers by click, key and typed yes (toy app, no tokens)"),
    "web-pictures": Suite("apps/fire/tests/e2e/test_web_pictures.py", "a web picture in a message is a link: no request leaves this machine while a reply streams, once it is whole or after a reload; a picture on this machine shows, an SVG that names web addresses asks for none; in Chromium and WebKit, a window and a phone (toy apps, no tokens)"),
    "tabs-panes": Suite("apps/fire/tests/e2e/test_tabs_panes.py", "a chat's working sign on its tab and pane, no black Working row, renaming a tab in place (toy app, no tokens)"),
    "touch-drag": Suite("apps/fire/tests/e2e/test_touch_drag.py", "touch and drag: every edge grabbed across 44 pt by a finger and unchanged for a mouse, the transcripts held still while a tab is carried and back where they were after, the carried tab's ghost as Orca's in Fire's tokens (toy app, no tokens)"),
    "pane-dividers": Suite("apps/fire/tests/e2e/test_pane_dividers.py", "pane dividers as in Orca: a 2x2 from panes.arrange built columns first, each line moving only its own split, the drag following the hand, kept across a reload, an older rows-first layout still loading (toy app, no tokens)"),
    "terminal-tabs": Suite("apps/fire/tests/e2e/test_terminal_tabs.py", "terminals as tabs in the panes on a scratch Orca's real terminals: ⌘T, the \"+\" menu's New Terminal and Search open one in the focused pane with the layout kept and the rail unchanged; vim, less, a curses program, colours, Ctrl-A/Ctrl-R/Esc with Terminal first, resize, scrollback, copy and paste, a drag split, close asking while a command runs, exit, a reload, the bell; an iPad pass (touch, 44 pt) and a phone with none; in Chromium and WebKit (its own new scratch Orca each run)"),
    "terminal-restart": Suite("apps/fire/tests/e2e/test_terminal_restart.py", "a terminal survives an Orca restart, Orca's way: the scratch Orca's orcad restarts while a terminal tab is open, its daemon keeps the shell, and the tab attaches again on its own with its output and its shell's variables kept, no Reconnect press; in Chromium and WebKit (its own new scratch Orca)"),
    "terminal-agent": Suite("apps/fire/tests/e2e/test_terminal_agent.py", "a terminal agent in Fire, Orca's way: with Orca's \"Open agents as: Terminal\" a chat Fire starts is the agent's CLI in a terminal, listed as a chat, one tab that flips in place between its own PTY (keys as typed: a prompt, a slash command, history, Esc, Ctrl-C) and its own transcript, by Orca's title-bar switch and ⌘⇧J; a structured chat still has no terminal; a reload; iPad width; in Chromium and WebKit (its own new scratch Orca each run)"),
    "bot-settings": Suite("apps/fire/tests/e2e/test_bot_settings.py", "a bot's settings and operations, both ways, on a scratch Orca: all 51 rows of packages/orca-bots/rows.json changed in Fire and read back from Orca, changed in Orca and shown in Fire; an agent's press, call or command changes no bot (its own new scratch Orca each run)"),
    "bot-loop": Suite("apps/fire/tests/e2e/test_bot_loop.py", "The whole bot loop from Fire on three made-up bots (a coordinator, a plant seller, a book finder): New bot, instructions and memory edited in Fire, the Home Chat from Fire's composer, the bot's items, Needs you question and worker (Orca's CLI from its chat) shown in Fire, the user's answer from Fire reaching the bot, memory and instructions outliving a new Home Chat (its own new scratch Orca each run)"),
    "group-move": Suite("apps/fire/tests/e2e/test_group_move.py", "a workspace group moved by its name strip: the strip at rest, hovered (a little taller, filled with the accent, nothing under it moves), selected, mid-drag with the drop overlay on the half it lands on, moved right of another and stacked below another, kept after a reload, light and dark; a press on a workspace in the sidebar focuses its group or opens it beside, never replacing one, and every group's workspace is marked in the sidebar, also after a reload; panes.split with a chat of another workspace opens a group beside the asking pane's, and a group opened in a narrow window never hides the others (its own new scratch Orca each run)"),
    "mac-is-parent": Suite("apps/fire/tests/e2e/test_mac_is_parent.py", "who takes from whom, through the real phone door: the iPad from the Mac, the iPhone from the Mac or the iPad, whichever was used last, nothing from the iPhone; chats closed on the Mac are closed on the iPad when it takes the Mac's panes, groups closed on the iPad bring nothing back once a chat works, and nothing closed on the iPad reaches the Mac (its own new scratch Orca each run)"),
    "bot-item-links": Suite("apps/fire/tests/e2e/test_bot_item_links.py", "a link to a bot's item in its chat, on an item as large as a busy bot's (over a hundred events, pictures of 1 to 9 MB, an open question): it opens from a closed page, another tab, the settings, a side chat, beside another group, on a slow read while the bot works; a failed read and an unknown item say so; the question, the pictures and a reply's own pictures show, and a link to a file in the bot's folder opens it (WebKit, its own new scratch Orca each run)"),
    "bot-create": Suite("apps/fire/tests/e2e/test_bot_create.py", "New bot from Fire step for step as Orca's: the + menu, the empty dialog's Add a name, the picture, Identity, the agent's model, effort, Fast and permission, a project, Create opening the bot's Home; Orca then holds the bot as its own New bot makes it for the same answers; an agent's press, call or command makes no bot (its own new scratch Orca each run)"),
    "streams-pool": Suite("apps/fire/tests/e2e/test_streams_pool.py", "more streams than the browser's six connections (the lease, the events, Orca's live feed, panes, files) on one socket: a send, a read and a pane's close answer, also at once after a relaunch, in Chromium and WebKit (its own new scratch Orca each run)"),
    "layouts": Suite("apps/fire/tests/e2e/test_layouts.py", "the window from a file: an agent puts the panel on the right (clone, edit, switch), a broken file keeps the last good and says why, undo and the fixed key bring Fire's own back (toy app, no tokens)"),
    "voices-box": Suite("apps/fire/tests/e2e/test_voices_follow_box.py", "the voice chip follows the box on a fresh install: Fish with no voice and VoxCPM2 downloading list no other engine's voices, say why and name the voice speaking (toy app, no tokens)"),
    "phone-wobble": Suite("apps/fire/tests/e2e/test_phone_wobble.py", "the chat only scrolls up and down: long words, paths, URLs, code, tables and a picture at three iPhone sizes, an iPad, 1024 and 1440, in WebKit (toy app, no tokens)"),
    "ipad-edges": Suite("apps/fire/tests/e2e/test_ipad_edges.py", "the iPad's edges: the usage line in the bottom safe area, clear of the corners and the window's resize grip, nothing of the page above the panes, with the iPad's insets and corner; a Mac window and the phone keep their feet (Chromium, toy app, no tokens)"),
    "room-layout": Suite("apps/fire/tests/e2e/test_room_layout.py", "the phone's layout or the tablet's, from the room there is: iPhones, iPads, desktop windows and a folding phone closed and open, every change of size keeping the chat and a half-written message, no button under a folding phone's clock or camera and an opened image clear of them whole; as a browser and with Fire's app played beside it, in WebKit and Chromium (toy app, no tokens)"),
    "tablet": Suite("apps/fire/tests/e2e/test_tablet.py", "the UI gate's iPad and iPhone pass: three iPad window states and three iPhones with their safe areas, corners and touch (the foot, the top, the band's colours, the sheet, the theme button, one pane on top, the two-line composer), and the page following the Mac's in place, in WebKit (toy app, no tokens)"),
    "first-run": Suite("apps/fire/tests/e2e/test_first_run.py", "the first run on a fresh Fire: the Mac, the set's downloads, the theme, connecting the app, Done (toy app, no tokens)"),
    "walk": Suite("apps/fire/tests/e2e/test_walk.py", "the walk: the user's real use on a live Orca (chats switched, a new one, an attachment, four widths, a split, the rail, dark), each step's window pixel-identical to its baseline, one composer throughout (its own new scratch Orca each run)"),
    "perf": Suite("apps/fire/tests/e2e/test_perf.py", "the speed check: the everyday moves and idle on a heavy user's scratch world (2000 sessions, 12 chats, CPU 4x), each against its budget (tools/ui-gate/perf.mjs)"),
    "ipad-keyboard": Suite("apps/fire/tests/e2e/test_ipad_keyboard.py", "the iPad's keyboard keeps the layout and makes room in the dock: WebKit as an iPad, two panes, the page shortened by the keyboard (and by a hardware keyboard's shortcut bar) in three window states (fixture engine, no Orca)"),
    "phone-typing": Suite("apps/fire/tests/e2e/test_phone_typing.py", "typing on the iPhone: the message box, the voice controls and the newest words move as one with the keyboard, a finger down the chat or a tap on it lets the keyboard go, no usage line and no group bar; every field takes its words and is too large for iOS to zoom into, what a finger opens stands whole on the screen, in WebKit as Fire for iPhone and as a browser (fixture engine, no Orca)"),
    "app-box": Suite("apps/fire/tests/e2e/test_app_box.py", "the iPhone app's own message box over the page's chat, the app played in Node: the switch and the fallbacks, typing and dictating at once, chat changes mid-sentence, a lost page, sending mid-sentence, push to talk sent and taken back (fixture engine, no Orca)"),
    "app-box-stands": Suite("apps/fire/tests/e2e/test_app_box_stands.py", "what the page puts over the iPhone app's own message box can be seen and pressed: a question's answers, a permission, a worker's prompt, a line; iPhone and iPad, in Chromium and WebKit (a stand-in Claude Code, no Orca)"),
    "needs-input": Suite("apps/fire/tests/e2e/test_needs_input.py", "a needs-input alert on a scratch Orca's Codex chat that asks a question: the engine's event carries the question Orca holds and the chat's agent, and the page's system notification (a stand-in shell, nothing on screen) has Fire's title and Orca's body for that question"),
    "agent-switch": Suite("apps/fire/tests/e2e/test_agent_switch.py", "the agent switch on a scratch Orca's Codex chat (other agents' models and CLI checks stood in, nothing started): the rail, a pick for the next message, Orca's pending line and Cancel, the switching send queued for the picked agent exactly as Orca's own wire sends it and deleted before it runs, an unswitched send unchanged; an agent's pick refused; the CLI update section in Orca's words, its Update reaching only a fake run, an agent's press and relay call refused"),
    "automation-run": Suite("apps/fire/tests/e2e/test_automation_run.py", "a scratch Orca's Codex chat held at a question with a message queued behind it: Orca's real card reads as its words with Edit; with the run record Orca writes on an automation's message stood in on its queue frames (Orca refuses bots.create to an agent's RPC caller), it reads as the automation's name and offers no Edit; without it, as before"),
    "plan-prompt": Suite("apps/fire/tests/e2e/test_plan_prompt.py", "`/plan <prompt>` typed in Fire's composer on a scratch Orca's Codex chat: Orca sets the chat's mode to Plan, then the prompt alone is sent (never the /plan word); /plan and /default alone set the mode and send nothing"),
    "command-dot": Suite("apps/fire/tests/e2e/test_command_dot.py", "a scratch Orca's Codex chat with two background commands running: each command row holds the sidebar's breathing light"),
    "context-usage": Suite("apps/fire/tests/e2e/test_context_usage.py", "a scratch Orca's Codex chat after a reply: the composer's wheel and its card say what Orca's own selector and words say on the facts Orca sent"),
    "message-box-row": Suite("apps/fire/tests/e2e/test_message_box_row_page.py", "the message box's control row for every app Fire connects (recordings of the real apps, found by themselves): a new chat, after a turn, during one, an old chat, at every step of the ladder; each setting an app sends in its place, equal spaces, the context ring with model and effort as one piece; the rows of all apps in one picture (no Orca, no tokens)"),
    "request-card": Suite("apps/fire/tests/e2e/test_request_card_page.py", "the card an agent asks with, with very long contents (a stand-in Claude Code): its question and its answers in view together in a low window, a split pane and on a phone"),
    "app-behaviours": Suite("apps/fire/tests/e2e/test_app_behaviours_page.py", "Fire's own behaviours in a chat of every app Fire connects (recordings of the real apps, found by themselves), as a user sees and presses them: find in the chat, older messages too; a picture the agent can't see, offered as one it can; the app's own / list; Go to File and @file; copying and folding messages; the dot for a reply not heard yet (no Orca, no tokens, no sound)"),
    "same-as-orca": Suite("apps/fire/tests/e2e/test_same_as_orca.py", "the same script (a question, a file change, approvals, a command's output, the context, the order, words into a running turn, the / list, effort, a stop, the chat opened again) in a scratch Orca's Codex chat and in one of Codex, OpenCode, Hermes, Copilot and Gemini CLI connected directly (recordings of the real apps): every behaviour an app's features.json calls yes looks as it does through Orca, also in its old chat after a restart"),
    "orca-screens": Suite("apps/fire/tests/e2e/test_orca_screens.py", "Orca's Tasks, Artifacts, Skills, Automations and Agent dashboard: each opened from its place, everything it does, left each way, reloaded; wide, narrow and as a phone (made-up Orca data, no Orca, no tokens)"),
    "strips": Suite("apps/fire/tests/e2e/test_strips.py", "every app's window, and an app with forty pages: the logos in one place and whole, also in a low window; every page opens from its strip or from Settings, and in Settings' search; wide, low, narrow and as a phone (made-up apps, no tokens)"),
    "chat-history": Suite("apps/fire/tests/e2e/test_chat_history.py", "a scratch Orca: Settings › Orca › Agents' chat history row and its writes, the large-history notice, a real Free up space answered by Orca, every agent press refused"),
    "orca-person-writes": Suite("apps/fire/tests/e2e/test_orca_person_writes.py", "what Orca takes only from a person, through the engine's routes on a scratch Orca's Codex chats: an approval allowed and denied, a question answered by choice and in words, an answer Orca refuses, the permission mode, every one of them refused to an agent; a saved session resumed in a terminal in its own folder"),
    "account-switch": Suite("apps/fire/tests/e2e/test_account_switch.py", "Orca's switching line on a scratch Orca's Codex chat whose turn hits Codex's usage limit: its bar and limit row as before; while Orca's status holds the turn for another saved account (stood in on the page's stream socket: a scratch Orca has no saved accounts), Orca's line in its place, no bar, no limit row, no continue row; a hold on another turn changes nothing; the turn as before once the hold ends"),
    "worker-chip": Suite("apps/fire/tests/e2e/test_worker_chip.py", "the worker chip and the workers' prompts on a scratch Orca's coordinator: workers in every state, two background commands, the chip, its rows and the approval card equal to Orca 1.4.309's own code; an agent's press of Allow, Clear or Stop refused with nothing sent; the user's Deny, Clear and Stop reach Orca (its own new scratch Orca chat each run)"),
}

#: Another app's own suites, by what they prove: its door (its page on the shared pieces), a chat drawn in it.
APP_DOOR, APP_CHAT = "app-door", "app-chat"


def _app_suites() -> tuple[dict[str, set[str]], list[str]]:
    """The suites of the other apps in this checkout, added to SUITES: role -> their names, and the apps' folders."""
    roles: dict[str, set[str]] = {APP_DOOR: set(), APP_CHAT: set()}
    folders = []
    for spec in sorted(ROOT.glob("apps/*/tests/e2e/suites.json")):
        folders.append(spec.parents[2].relative_to(ROOT).as_posix())
        for name, suite in json.loads(spec.read_text())["suites"].items():
            SUITES[name] = Suite(suite["path"], suite["what"])
            roles[suite["role"]].add(name)
    return roles, folders


APP_SUITES, APP_FOLDERS = _app_suites()

#: browser_e2e.mjs's scenarios (its ALL list; a test keeps the two the same).
SCENARIOS = ("load", "conversation", "swedish", "barge", "stop", "steer", "queue", "queue_keys", "queue_voice", "queue_edit",
             "ptt", "dictation", "approval", "approval_voice", "enrol")
COUNT_SCENARIOS = frozenset({"stop", "steer", "queue", "queue_keys"})
#: The code the count scenarios exist for: the queue, the turn, stop and steer.
COUNT_CODE = ("engine/fire_engine/lane.py", "engine/fire_engine/watch.py", "engine/fire_engine/queue_routes.py",
              "engine/fire_engine/voice_steer.py", "engine/fire_engine/turn_speaker.py",
              "packages/composer-voice/src/QueuedMessages.tsx", "packages/composer-voice/src/queue-writes.ts",
              "packages/composer-voice/lift/src/usecases/cancelTurn.ts",
              "packages/transcript/src/orca/components/native-chat/queue/*.ts*",
              "packages/transcript/src/orca/components/native-chat/OrcaTurnRows.tsx",
              "packages/transcript/src/orca/shared/queued-cards.ts", "packages/transcript/src/orca/shared/native-chat-turn-status.ts",
              "packages/orca-client/src/companion-api.ts", "apps/fire/tests/e2e/browser_e2e.mjs", "apps/fire/tests/e2e/test_e2e.py")

EVERYTHING = "*"  # a rule's pick: every suite, every scenario
VOICE = ("conversation", "swedish", "barge", "stop", "ptt", "dictation", "queue_voice", "approval_voice", "enrol")
QUEUE = ("stop", "steer", "queue", "queue_keys", "queue_voice", "queue_edit")
COMPOSER = ("load", "stop", "steer", "queue", "queue_keys", "queue_edit", "dictation", "approval")
TRANSCRIPT = ("load", "conversation", "stop", "steer", "queue", "queue_keys", "queue_edit", "approval")
VOICE_SUITES = {"voice-carry": (), "voice-id-press": (), "voice-input": (), "voice-floor": (), "ptt-hold": (), "replay": (), "two-door": ()}

# (globs, picks). A pick maps a suite to the fire-e2e scenarios it needs (other suites run whole: ()). The first rule a
# file matches decides for it, so put narrow rules before broad ones. Globs are fnmatch's: "*" crosses "/".
RULES: list[tuple[tuple[str, ...], object]] = [
    # the spacing guard's own files run it alone
    (("apps/fire/tests/e2e/*spacing_rhythm*", "tools/check-spacing.mjs", "tools/spacing-*.json"), {"spacing": ()}),
    # the squeezed-text check's own files run it alone
    (("apps/fire/tests/e2e/*squeeze*", "tools/check-squeeze.mjs", "tools/squeeze*"), {"squeeze": ()}),
    # nothing to run
    (("docs/*", "*.md", ".gate/*", "engine/tests/*", "packages/*/test/*", "packages/composer-voice/lift/test/*",
      "apps/*/test/*", "tools/orca-client/*", ".claude/*", "packages/composer-voice/lift/LIFT-MANIFEST.tsv"), {}),  # the lift check
    # the harness and the build: everything
    (("apps/fire/tests/e2e/e2e_chats.py", "apps/fire/tests/e2e/make_clips.py", "package.json", "package-lock.json",
      "tsconfig.json", "packages/composer-voice/vite-preset.ts", "apps/*/vite.config.ts", "apps/fire/run.sh",
      "setup.sh", "engine/requirements*", "engine/fire_engine/app.py", "engine/fire_engine/orca_chat.py",
      "engine/fire_engine/orca_rpc.py", "engine/fire_engine/orca_home.py", "engine/fire_engine/resources.py",
      "engine/fire_engine/__main__.py"), EVERYTHING),
    (("apps/fire/tests/e2e/suites_for.py",), {}),
    # the iPad's top band reads the page's colours with its own probe: the tablet pass runs that probe in the page
    (("apps/ios/Sources/PadEdges.swift", "tools/ui-gate/tablet.mjs", "apps/fire/tests/e2e/test_tablet.py"), {"tablet": ()}),
    # the iPhone app: no Fire page or engine code; its proof is its own XCTest and a muted Simulator (apps/ios/README.md)
    # its edges' contract with the page: the corner it hands the page and the tokens its band reads
    (("apps/ios/Sources/PadEdges.swift",), {"ipad-edges": ()}),
    (("apps/ios/*",), {}),
    (("apps/fire/tests/e2e/*composer_menu*", "packages/ui/src/ComposerMenu.tsx", "packages/files/src/FileMentions.tsx",
      "packages/composer-voice/src/LiveChatControls.tsx", "packages/ui/src/orca/components/native-chat/NativeChatPopover.tsx"), {"composer-menu": ()}),
    (("apps/fire/tests/e2e/*composer_block*", "apps/fire/tests/e2e/composer_row.mjs"), {"composer-block": ()}),
    (("apps/fire/tests/e2e/*message_box_row*", "apps/fire/tests/e2e/*app_behaviours*", "apps/fire/tests/e2e/*request_card*", "apps/fire/tests/e2e/app_chats.mjs"), {}),
    (("apps/fire/tests/e2e/test_walk.py", "apps/fire/tests/e2e/walk_world.py", "tools/ui-gate/walk.mjs", "tools/ui-gate/still.mjs", "tools/ui-gate/walk-baselines/*"),
     {"walk": ()}),
    (("apps/fire/tests/e2e/test_perf.py", "apps/fire/tests/e2e/perf_world.py", "tools/ui-gate/perf.mjs", "tools/ui-gate/perf_seed.py"),
     {"perf": ()}),
    (("packages/composer-voice/src/ComposerFit.tsx", "packages/composer-voice/src/composer-fit.css"),
     {"composer-block": (), "fire-e2e": COMPOSER, "no-orca": (), "tabs-panes": (), "ipad-keyboard": (), "touch-drag": ()}),
    # each suite's own files: that suite
    (("apps/fire/tests/e2e/test_e2e.py", "apps/fire/tests/e2e/browser_e2e.mjs"), {"fire-e2e": SCENARIOS}),
    (("apps/fire/tests/e2e/*two_door*",), {"two-door": ()}),
    (("apps/fire/tests/e2e/*replay*",), {"replay": ()}),
    (("apps/fire/tests/e2e/*voice_id*",), {"voice-id-press": ()}),
    (("apps/fire/tests/e2e/*voice_carry*", "apps/fire/tests/e2e/noise_row_e2e.mjs"), {"voice-carry": ()}),
    (("apps/fire/tests/e2e/*voice_input*",), {"voice-input": ()}),
    (("apps/fire/tests/e2e/*voice_floor*",), {"voice-floor": ()}),
    (("apps/fire/tests/e2e/*ptt_long_hold*",), {"ptt-hold": ()}),
    (("apps/fire/tests/e2e/test_chatterbox.py",), {"chatterbox": ()}),
    (("apps/fire/tests/e2e/test_voice_engines.py",), {"voice-engines": ()}),
    (("apps/fire/tests/e2e/*agency*",), {"agency": ()}),
    (("packages/fire-floor/src/appearance/McpSettings.tsx",), {"mcp-confirm": (), "fire-e2e": ("load",)}),
    (("packages/ui/src/ActionConfirm.tsx",), {"mcp-confirm": (), "fire-e2e": ("load",), APP_DOOR: ()}),
    (("apps/fire/tests/e2e/*mcp_confirm*",), {"mcp-confirm": ()}),
    (("apps/fire/tests/e2e/*settings_ownership*", "apps/fire/tests/e2e/*settings_loading*", "packages/fire-floor/src/appearance/FireSettings.tsx",
      "packages/fire-floor/src/appearance/AppThemeSettings.tsx", "packages/fire-floor/src/appearance/app-settings.ts",
      "packages/fire-floor/src/appearance/settings-organization.ts", "packages/ui/src/settings/*", "apps/fire/tests/e2e/*settings_standard*",
      "packages/first-run/src/FirstRunPanel.tsx", "packages/side-pane/src/SettingsFormView.tsx", "packages/side-pane/src/SettingsFieldRow.tsx",
      "packages/side-pane/src/settings-form.css", "packages/side-pane/src/bot-page/settings/*"), {"settings-ownership": ()}),
    (("apps/fire/tests/e2e/*choice_cards*", "packages/first-run/src/ChoiceCard.tsx", "packages/composer-voice/src/AlphaVoice.tsx",
      "packages/composer-voice/src/VoiceBoxes.tsx", "packages/composer-voice/src/voice-boxes.css",
      "packages/chat-lifecycle/src/orca/components/agent-session-continuation/*"), {"choice-cards": ()}),
    (("apps/fire/tests/e2e/*model_places*", "packages/transcript/src/orca/components/native-chat/ModelPicker.tsx",
      "packages/transcript/src/orca/components/native-chat/ChatSettingsPicker.tsx", "packages/ui/src/orca/components/native-chat/ModelChoiceList.tsx",
      "packages/side-pane/src/SettingsAgentPicker.tsx", "packages/side-pane/src/ListCommandPageForm.tsx", "packages/side-pane/src/section-page.css", "packages/side-pane/src/bot-page/NewBotDialog.tsx",
      "packages/chat-lifecycle/src/NewChatDialog.tsx", "packages/chat-lifecycle/src/orca/components/agent-session-continuation/*"), {"model-places": ()}),
    (("apps/fire/tests/e2e/*no_orca*", "apps/fire/tests/e2e/layers_e2e.mjs"), {"no-orca": (), "phone-wobble": ()}),
    (("apps/fire/tests/e2e/*phone_wobble*",), {"phone-wobble": ()}),
    # Old chats, however many: what reads them in batches, and what asks for more.
    (("apps/fire/tests/e2e/*older_chats*", "engine/saint_elmo_kit/chat_list.py", "engine/saint_elmo_kit/chat_files.py",
      "packages/orca-client/src/older-chats.ts"), {"older-chats": (), "fire-e2e": ("load",), APP_DOOR: (), APP_CHAT: ()}),
    # Fire's splash at a start: what the engine and the page tell the shell, and the shells' own page and probe.
    (("apps/fire/tests/e2e/*opening*", "engine/fire_engine/opening.py", "packages/fire-floor/src/opening.ts",
      "apps/mac/Resources/fire-splash/*"), {"opening": ()}),
    (("apps/fire/tests/e2e/*splash_dots*", "apps/mac/Resources/fire-splash/index.html"), {"splash-dots": ()}),
    (("apps/fire/tests/e2e/*splash_art*", "apps/mac/Resources/fire-splash/art/*", "apps/mac/Resources/fire-splash/paint.js",
      "apps/mac/Resources/fire-splash/index.html", "apps/mac/Resources/fire-splash/eight.json"), {"splash-art": ()}),
    (("engine/fire_engine/continuity.py", "packages/fire-floor/src/fire-boot.ts"), {"opening": (), "fire-e2e": ("load",)}),
    (("apps/fire/tests/e2e/*ipad_edges*",), {"ipad-edges": ()}),
    (("packages/side-pane/src/phone.ts", "packages/side-pane/src/shell.css", "packages/ui/src/signs-edge.ts",
      "packages/ui/src/orca/components/editor/pan-zoom-image.css", "apps/fire/tests/e2e/*room_layout*"), {"room-layout": ()}),
    (("apps/fire/tests/e2e/*first_run*",), {"first-run": ()}),
    (("apps/fire/tests/e2e/*plain_*", "apps/fire/tests/e2e/setup_preview*"), {"plain-setup": ()}),
    (("apps/fire/tests/e2e/*themes_e2e*", "apps/fire/tests/e2e/test_themes.py",), {"themes": ()}),
    (("apps/fire/tests/e2e/*theme_choice*",), {"theme-choice": ()}),
    (("apps/fire/tests/e2e/*voices_follow_box*",), {"voices-box": ()}),
    # The themes the user makes: made themes compiled in the page
    # by the token layer's own code, their files in the engine, the window's material layer, panes laid out.
    (("engine/fire_engine/theme_routes.py", "engine/fire_engine/themes/*", "packages/tokens/src/made-themes.ts", "packages/tokens/src/css.ts",
      "packages/ui/src/made-themes-page.ts", "packages/ui/src/material.css"),
     {"themes": (), "fire-e2e": ("load",), "selection": (), "theme-choice": ()}),
    # The settings every device shares: the theme chosen, and its copy that draws before the engine answers.
    (("engine/fire_engine/fire_settings.py",), {"theme-choice": (), "fire-e2e": ("load",)}),
    # panes.arrange's grid: laid out by the themes suite's agent, and dragged apart by the pane dividers' suite
    (("packages/fire-floor/src/pane-grid.ts",), {"themes": (), "pane-dividers": (), "fire-e2e": ("load",)}),
    # Setup's mount in a door's window.
    (("packages/composer-voice/src/FireSetup.tsx",), {"first-run": (), "plain-setup": ()}),
    # The first run: its panes, its engine half, and the preview harness page.
    (("apps/fire/first-run.html", "apps/fire/vite.first-run.config.ts", "apps/fire/src/first-run.tsx",
      "packages/first-run/src/FirstRunPreview.tsx", "packages/first-run/src/fixtures.ts"), {}),
    (("packages/first-run/*", "engine/fire_engine/first_run*", "engine/fire_engine/box_catalog*"), {"first-run": (), "plain-setup": (), "fire-e2e": ("load",)}),
    # The downloads label, and where it stands.
    (("packages/first-run/src/DownloadsList.tsx", "packages/first-run/src/label-place.ts", "packages/first-run/src/FirstRunPanel.tsx",
      "apps/fire/tests/e2e/voice_download_e2e.mjs"), {"voice-download": ()}),
    # The surface relay, its page bridge and the CLI.
    (("engine/fire_engine/surface.py", "engine/fire_engine/close_ask.py", "engine/fire_engine/chat_roles.py",
      "packages/surface/*", "packages/fire-floor/src/FireSurface.tsx", "tools/surface.mjs"), {"agency": (), "approvals": (), "two-door": (), "themes": (), "selection": (), "theme-choice": (), "opening": ()}),
    # The coordinator relationship: Orca's crew read in the engine, the client hook, the panel's nesting.
    (("engine/fire_engine/crew.py", "packages/orca-client/src/crew.ts"), {"agency": (), "two-door": ()}),
    # The panel itself: the side-pane picks plus the agency suite (it nests workers under their coordinator).
    (("packages/side-pane/src/OrcaPanel.tsx",), {"fire-e2e": ("load",), "two-door": (), APP_DOOR: (), "agency": (),
                                                 "no-orca": ()}),
    # The connection kit: only bridges and the contract's tests load host.py / fixture_home.py; the engine imports the
    # kit's extension and registry modules, which the homes rule covers.
    (("engine/saint_elmo_kit/host.py", "engine/saint_elmo_kit/fixture_home.py"), {}),
    (("engine/saint_elmo_kit/*",), {APP_DOOR: (), APP_CHAT: ()}),
    # Release staging (tools/release): run by the release owner, never by an engine or a page under test.
    (("tools/release/*",), {}),
    # the engine
    (("engine/fire_engine/lane.py", "engine/fire_engine/watch.py"),
     {"fire-e2e": ("load", "conversation", *QUEUE, "approval"), "two-door": (), "voice-carry": (), APP_CHAT: (),
      "approvals": (), "no-orca": ()}),
    (("engine/fire_engine/queue_routes.py", "engine/fire_engine/voice_steer.py"), {"fire-e2e": QUEUE}),
    (("engine/fire_engine/turn_speaker.py",), {"fire-e2e": ("conversation", *QUEUE), "replay": (), "voice-floor": ()}),
    (("engine/fire_engine/voice_floor.py",), {"fire-e2e": ("conversation", "barge", "ptt"), "voice-floor": (), "ptt-hold": ()}),
    (("engine/fire_engine/voice_id_controller.py",), {"fire-e2e": ("enrol",), "voice-id-press": ()}),
    # Every voice engine in the app: its table, its paired boxes, its worker.
    (("engine/fire_engine/voice_engines.py", "engine/fire_engine/stacks/voiced.py", "engine/tools/tts_worker.py"),
     {"fire-e2e": VOICE, **VOICE_SUITES, "chatterbox": (), "voice-engines": ()}),
    (("engine/fire_engine/voice_*.py", "engine/fire_engine/playback_generation.py", "engine/fire_engine/stacks/pvad*",
      "engine/fire_engine/stacks/kokoro*", "engine/fire_engine/stacks/__init__.py", "engine/fire_engine/stacks/base*"),
     {"fire-e2e": VOICE, **VOICE_SUITES}),
    (("engine/fire_engine/chatterbox.py", "engine/fire_engine/stacks/chatterbox*", "engine/tools/chatterbox*"),
     {"chatterbox": ()}),
    # The ears' workers (v1's ears): every newest-ASR box hears through them.
    (("engine/tools/mlx_asr_worker.py", "engine/tools/asr_worker_*"),
     {"fire-e2e": VOICE, **VOICE_SUITES, "chatterbox": ()}),
    (("engine/fire_engine/stacks/*",), {"fire-e2e": VOICE, **VOICE_SUITES, "chatterbox": (), "voice-engines": ()}),
    (("engine/fire_engine/chat_voices.py", "engine/fire_engine/kokoro_roster.py"), {"fire-e2e": ("conversation",), "replay": (),
                                                                                "chatterbox": ()}),
    # the voice picker's engine half: it picks the box a voice socket opens on, and swaps it live
    (("engine/fire_engine/chat_speech.py", "engine/fire_engine/chat_speech_routes.py", "engine/fire_engine/voice_boxes.py"),
     {"fire-e2e": VOICE, **VOICE_SUITES, "chatterbox": (), "voices-box": ()}),
    # The voice packs: a box's shipped voices; no stack reads them before they land.
    (("engine/fire_engine/boxes/voice_packs.py", "engine/fire_engine/boxes/recipes/voices/*"), {"voices-box": ()}),
    # The voice boxes download themselves: every stack's availability reads their
    # receipts and files, so a change there is a change to which voice opens.
    (("engine/fire_engine/boxes/*",), {"fire-e2e": VOICE, **VOICE_SUITES, "chatterbox": (), "voice-engines": ()}),
    (("engine/fire_engine/speech_*.py", "engine/fire_engine/heard.py"), {"fire-e2e": ("conversation",), "replay": ()}),
    (("engine/fire_engine/doors.py", "engine/fire_engine/lease.py"),
     {"two-door": (), "voice-carry": (), "opening": ()}),
    # The connection library: the shipped bridges run only when the user connects Codex or Claude Code, so no
    # e2e engine runs them (engine/tests/test_connections.py does, against fake apps); its engine half is the homes'.
    (("engine/connections/*",), {}),
    # Where an agent starts: the ~/Fire folder, the ACP client and home that
    # start agents in it, and the setup that probes them. Connect all (first-run) and another app's chat (no-orca) run them.
    (("engine/fire_engine/fire_folder.py", "engine/fire_engine/acp_client.py", "engine/fire_engine/acp_home.py",
      "engine/fire_engine/connection_setup.py"), {"first-run": (), "no-orca": (), "fire-e2e": ("load",)}),
    (("engine/fire_engine/homes/*", "engine/fire_engine/connections.py"),
     {APP_DOOR: (), APP_CHAT: (), "no-orca": (), "opening": ()}),
    (("engine/fire_engine/chat_lifecycle.py", "engine/fire_engine/hidden_chats.py", "engine/fire_engine/projects.py",
      "engine/fire_engine/handoff.py",
      "engine/fire_engine/navigator.py", "engine/fire_engine/usage_routes.py", "engine/fire_engine/attachment*",
      "engine/fire_engine/attachments.py", "engine/fire_engine/named_paths.py", "engine/fire_engine/file_links.py",
      "engine/fire_engine/file_kinds.py"),
     {"fire-e2e": ("load",), "no-orca": ()}),
    (("engine/tools/*",), {}),
    # Whether Windows starts a payload program (Fish's speech.exe) before its box downloads: asked only on Windows, which
    # no e2e runs; engine/tests/test_fish_windows_start.py covers it.
    (("engine/fire_engine/native_launch.py",), {}),
    # the page
    # the chip's client: its routes and hooks (the voice picker), on every voice path as before, and the fresh-install chip
    (("packages/composer-voice/src/voice-per-chat.ts",),
     {"fire-e2e": VOICE, **VOICE_SUITES, "voices-box": ()}),
    (("packages/composer-voice/lift/src/lib/voice/*", "packages/composer-voice/lift/src/shared/voice-web/*",
      "packages/composer-voice/lift/voice-web/*", "packages/composer-voice/src/voice-*",
      "packages/composer-voice/src/VoiceOutputMute.tsx"),
     {"fire-e2e": VOICE, **VOICE_SUITES}),
    (("packages/composer-voice/src/door-lease.ts",), {"two-door": (), "voice-carry": ()}),
    (("packages/composer-voice/src/QueuedMessages.tsx", "packages/composer-voice/src/queue-writes.ts",
      "packages/transcript/src/orca/components/native-chat/queue/*", "packages/transcript/src/orca/native-chat-queue.css"),
     {"fire-e2e": QUEUE}),
    (("packages/composer-voice/src/ChatVoicePicker.tsx", "packages/composer-voice/src/chat-voice.css",
      "packages/composer-voice/src/VoiceBoxes.tsx", "packages/composer-voice/src/voice-boxes.css"),
     {"fire-e2e": ("load", "conversation"), "replay": (), "chatterbox": (), "voices-box": ()}),

    (("packages/composer-voice/lift/src/components/Composer.tsx", "packages/composer-voice/lift/src/components/composer/*",
      "packages/composer-voice/lift/src/components/AgentConversationComposer.tsx",
      "packages/composer-voice/src/Composer*", "packages/composer-voice/src/composer-*",
      "packages/composer-voice/src/draft-keeper.ts", "packages/composer-voice/src/attachment-convert.ts",
      "packages/composer-voice/src/ConvertOfferCard.tsx", "packages/composer-voice/src/PaneFileDrop.tsx",
      "packages/composer-voice/src/orca/*"),
     {"fire-e2e": COMPOSER, "no-orca": ()}),
    (("packages/composer-voice/lift/src/components/ConversationControlPlane.tsx",
      "packages/composer-voice/lift/src/components/conversation-header/*"),
     {"fire-e2e": ("load", "conversation", "stop", "ptt", "dictation"), "voice-carry": ()}),
    (("packages/transcript/src/orca/components/native-chat/prompts/*",), {"fire-e2e": ("approval", "approval_voice"), "approvals": ()}),
    # the chat's markdown: what it draws must fit the column (the phone's wobble), and asks no site for a picture
    (("packages/composer-voice/lift/src/shared/transcript-widgets/*",), {"fire-e2e": ("load",), "composer-block": (), "phone-wobble": (), "web-pictures": ()}),
    (("apps/fire/tests/e2e/*web_pictures*",), {"web-pictures": ()}),
    (("apps/fire/tests/e2e/*approvals_are_yours*",), {"approvals": ()}),
    (("packages/transcript/src/web-pictures.ts", "packages/transcript/src/orca/components/native-chat/media/images/*"),
     {"fire-e2e": TRANSCRIPT, "replay": (), "phone-wobble": (), "web-pictures": ()}),
    (("packages/transcript/src/orca/components/native-chat/OrcaTurnRows.tsx",
      "packages/transcript/src/orca/native-chat-turns.css"),
     {"fire-e2e": ("conversation", "stop", "steer", "queue"), "replay": ()}),
    (("packages/transcript/src/orca/components/tab-group/*", "packages/transcript/src/orca/components/tab-bar/*",
      "packages/transcript/src/orca/store/*"),
     {"fire-e2e": ("load",), "two-door": (), "tabs-panes": (), "pane-dividers": (), "touch-drag": ()}),
    # the tab strip's and panes' look: a working chat's sign and its transcript's light
    (("packages/transcript/src/orca/orca-theme.css",), {"fire-e2e": TRANSCRIPT, "replay": (), "two-door": (), "tabs-panes": (), "touch-drag": ()}),
    (("apps/fire/tests/e2e/tabs_panes_e2e.mjs", "apps/fire/tests/e2e/test_tabs_panes.py"), {"tabs-panes": ()}),
    (("apps/fire/tests/e2e/selection_e2e.mjs", "apps/fire/tests/e2e/test_selection.py"), {"selection": ()}),
    (("apps/fire/tests/e2e/pane_dividers_e2e.mjs", "apps/fire/tests/e2e/test_pane_dividers.py"), {"pane-dividers": ()}),
    (("apps/fire/tests/e2e/touch_drag_e2e.mjs", "apps/fire/tests/e2e/test_touch_drag.py"), {"touch-drag": ()}),
    # The page's event streams on one socket: the socket, the page's client, the proof. Every stream rides it: Fire's
    # events and watches, the lease across doors, another app's file viewer.
    (("engine/fire_engine/streams.py", "packages/ui/src/event-streams.ts"),
     {"streams-pool": (), "fire-e2e": ("load", "conversation"), "two-door": (), APP_DOOR: ()}),
    (("apps/fire/tests/e2e/*streams_pool*",), {"streams-pool": ()}),
    # a bot's settings and operations: Orca's lifted model, Fire's bot pages and Settings › Bots, the page's write path
    # and its user-only guard, the engine's owner route, the live frames the bot views follow, and the + menu
    (("apps/fire/tests/e2e/*bot_settings*", "packages/orca-bots/*", "packages/side-pane/src/bot-page/*",
      "packages/side-pane/src/OrcaPanel.tsx", "packages/orca-client/src/bot-settings.ts", "packages/orca-client/src/bot-page.ts",
      "packages/chat-lifecycle/src/orca/components/tab-bar/BotNewChatMenu.tsx", "packages/saint-elmo-contract/world/families/bots.json",
      "engine/fire_engine/orca_bot_settings.py", "engine/fire_engine/orca_bot_page.py", "engine/fire_engine/orca_live_sidecar.cjs"),
     {"bot-settings": ()}),
    # New bot: Orca's lifted model and its dialog's words, Fire's dialog and the + menu, the engine's reads and owner route
    (("apps/fire/tests/e2e/*bot_create*", "apps/fire/tests/e2e/*bot_settings*", "packages/orca-bots/*",
      "packages/side-pane/src/bot-page/NewBotDialog.tsx", "packages/side-pane/src/bot-page/BotsSection.tsx",
      "packages/side-pane/src/bot-page/bot-page.css", "packages/side-pane/src/OrcaPanel.tsx",
      "packages/orca-client/src/bot-settings.ts", "engine/fire_engine/orca_bot_settings.py", "engine/fire_engine/lane.py",
      "engine/fire_engine/app.py"),
     {"bot-create": ()}),
    # a bot's item links: the link in the transcript, the bot page's item view, the engine's item read and a chat's images
    (("apps/fire/tests/e2e/*bot_item_links*", "apps/fire/tests/e2e/bot_settings_page.mjs", "packages/side-pane/src/bot-page/BotPage*",
      "packages/side-pane/src/bot-page/BotItemView.tsx", "packages/side-pane/src/bot-page/BotGroupSurface.tsx",
      "packages/side-pane/src/bot-page/bot-item-link.ts", "packages/side-pane/src/bot-page/bot-page.css",
      "packages/orca-client/src/bot-page.ts", "packages/transcript/src/item-link-context.ts",
      "engine/fire_engine/orca_bot_page.py", "engine/fire_engine/attachment_routes.py",
      "engine/fire_engine/file_links.py"),
     {"bot-item-links": ()}),
    # the whole bot loop: making, editing, chatting, items and answers, workers and memory, from Fire's page
    (("apps/fire/tests/e2e/*bot_loop*", "packages/orca-bots/*", "packages/side-pane/src/bot-page/*",
      "packages/side-pane/src/OrcaPanel.tsx", "packages/orca-client/src/bot-settings.ts", "packages/orca-client/src/bot-page.ts",
      "engine/fire_engine/orca_bot_settings.py", "engine/fire_engine/orca_bot_page.py", "engine/fire_engine/lane.py",
      "engine/fire_engine/app.py"),
     {"bot-loop": ()}),
    # workspace groups: their frame, their name strip as a handle, their arrangement and how it is kept
    (("apps/fire/tests/e2e/*group_move*", "apps/fire/tests/e2e/*sidebar_press*", "apps/fire/tests/e2e/*split_any_workspace*",
      "packages/fire-floor/src/window-group-*", "packages/fire-floor/src/group-snap.ts", "packages/fire-floor/src/FireSurface.tsx",
      "packages/transcript/src/orca/store/split-store.ts",
      "packages/transcript/src/orca/store/window-groups.ts", "packages/side-pane/src/open-beside.tsx", "packages/side-pane/src/OrcaPanel.tsx"),
     {"group-move": ()}),
    # the Mac's panes and closed chats, taken by a paired device
    (("apps/fire/tests/e2e/*mac_is_parent*", "engine/fire_engine/hidden_chats.py", "engine/fire_engine/pane_layout.py", "engine/fire_engine/paired_device.py",
      "packages/fire-floor/src/pane-carry.ts", "packages/transcript/src/orca/store/split-carry.ts",
      "packages/transcript/src/orca/store/bot-space.ts"),
     {"mac-is-parent": ()}),
    # terminals in the panes: the terminal's pieces, its tabs, the "+" that opens one, Search's jump, the bell
    (("apps/fire/tests/e2e/*terminal_tabs*", "packages/fire-floor/src/terminal-tabs.tsx", "packages/side-pane/src/terminal-tabs.ts",
      "packages/side-pane/src/TerminalPane.tsx", "packages/side-pane/src/TerminalEmulator.tsx", "packages/side-pane/src/terminal-*",
      "packages/chat-lifecycle/src/orca/components/tab-bar/TabBarNewChat.tsx", "packages/chat-lifecycle/src/orca/components/tab-bar/tab-bar-new-chat.css",
      "engine/fire_engine/terminal_routes.py"), {"terminal-tabs": ()}),
    # a terminal across an Orca restart: the emulator's reattach, the terminal socket, the scratch Orca's restart-orcad
    (("apps/fire/tests/e2e/*terminal_restart*", "packages/side-pane/src/TerminalEmulator.tsx", "engine/fire_engine/terminal_routes.py",
      "tools/scratch-orca.sh"), {"terminal-restart": ()}),
    # agents Orca runs in a terminal: the engine's start, listing and transcript, the tab's two views, the Codex double
    (("apps/fire/tests/e2e/*terminal_agent*", "packages/fire-floor/src/terminal-agents.*", "engine/fire_engine/terminal_agents.py",
      "engine/fire_engine/chat_lifecycle.py", "engine/tests/fake_apps/scratch_codex.py", "engine/fire_engine/orca_history.py",
      "packages/composer-voice/src/ChatTabGroup.tsx", "packages/chat-lifecycle/src/ChatLifecycle.tsx",
      "packages/orca-client/src/chat-lifecycle-api.ts", "packages/transcript/src/orca/store/split-model.ts"),
     {"terminal-agent": (), "terminal-tabs": ()}),
    # the window from a file: the layout package, its engine files and its e2e; Fire's frame is
    # drawn by it (the ledger's frame item, in composer-block), and another app's shell goes through the same renderer
    (("packages/layout/*", "engine/fire_engine/layout_routes.py", "apps/fire/tests/e2e/layouts_e2e.mjs",
      "apps/fire/tests/e2e/test_layouts.py"),
     {"layouts": (), "composer-block": (), "fire-e2e": ("load",), "agency": (), APP_DOOR: ()}),
    # file links and the viewer's opener: they draw inside agent prose, so the reading cue and replay
    (("packages/transcript/src/orca/components/native-chat/links/*", "packages/transcript/src/file-open-context.ts"),
     {"fire-e2e": ("load", "conversation"), "replay": ()}),
    # the file viewer beside the chat: opened from those links; no-orca reads the files route through an app
    (("packages/files/*",), {"fire-e2e": ("load", "conversation"), "replay": (), "no-orca": (), "web-pictures": ()}),
    # a spoken row's life (voice-input fix): heard rows, Not sent, the row that settles in place
    (("packages/transcript/src/orca-transcript.ts", "packages/transcript/src/heard-rows.css",
      "packages/composer-voice/src/heard-rows.ts"),
     {"fire-e2e": TRANSCRIPT, "replay": (), "voice-carry": (), "voice-input": ()}),
    (("packages/transcript/*",), {"fire-e2e": TRANSCRIPT, "replay": (), "phone-wobble": (), "web-pictures": ()}),
    (("packages/composer-voice/*",), {"fire-e2e": ("load",), "composer-block": ()}),
    # the phone switch (html[data-phone]) and the iPad's keyboard: its own proof, and what the side pane's code runs
    (("packages/side-pane/src/phone.ts", "packages/side-pane/src/keyboard.ts", "apps/fire/tests/e2e/*ipad_keyboard*"),
     {"ipad-keyboard": (), "fire-e2e": ("load",), "two-door": (), APP_DOOR: (), "no-orca": (), "layouts": ()}),
    # the phone keyboard's movement, and what it carries or puts away
    (("packages/side-pane/src/typing-motion.ts", "packages/side-pane/src/keyboard.ts", "packages/side-pane/src/shell.css",
      "packages/composer-voice/src/composer-fit.css", "packages/side-pane/src/OrcaPanel.tsx",
      "apps/fire/tests/e2e/*phone_typing*", "apps/fire/tests/e2e/*phone_fields*",
      "apps/fire/tests/e2e/*phone_whole*", "packages/ui/src/finger-hold.*", "packages/composer-voice/src/ChatVoicePicker.tsx", "packages/composer-voice/src/chat-voice.css", "packages/side-pane/src/UsageMeter.tsx", "packages/side-pane/src/usage.css"), {"phone-typing": ()}),
    # the iPhone app's own message box (apps/ios BoxDock.swift, BoxBridge.swift) and the page's half of it
    (("packages/composer-voice/src/native-box/*", "packages/composer-voice/src/ChatFloor.tsx", "packages/side-pane/src/typing-motion.ts",
      "packages/fire-floor/src/appearance/MessageBoxSetting.tsx", "apps/fire/tests/e2e/*app_box*"), {"app-box": (), "app-box-stands": ()}),
    (("packages/composer-voice/src/native-box/AppBox.tsx",), {"phone-typing": ()}),
    # applying an update: the window's one line while Fire restarts or reloads into it
    (("apps/fire/tests/e2e/*updating_line*",), {"updating-line": ()}),
    (("apps/fire/tests/e2e/report_e2e.mjs", "apps/fire/tests/e2e/test_report.py", "packages/fire-floor/src/appearance/report.ts",
      "packages/fire-floor/src/appearance/SupportSettings.tsx", "engine/fire_engine/support_*.py", "engine/fire_engine/speech_numbers.py", "engine/fire_engine/computer_facts.py",
      "engine/fire_engine/trouble.py"), {"report": ()}),
    (("apps/fire/tests/e2e/*release_row*", "packages/fire-floor/src/appearance/release.ts"), {"release-row": ()}),
    (("packages/fire-floor/src/appearance/ReleaseUpdates.tsx",), {"release-row": (), "updating-line": (), "fire-e2e": ("load",)}),
    (("packages/side-pane/src/update-link.ts", "packages/side-pane/src/UpdateLink.tsx", "packages/side-pane/src/UpdatingLine.tsx"),
     {"updating-line": (), "release-row": (), "fire-e2e": ("load",), "two-door": (), APP_DOOR: (), "no-orca": (), "layouts": (),
      "phone-wobble": (), "ipad-edges": ()}),
    # the side panel's edge and the change history's line: what a finger grabs (touch-drag), and the side pane's own
    (("packages/side-pane/src/shell.css", "packages/side-pane/src/changes-and-diff.css"),
     {"fire-e2e": ("load",), "two-door": (), APP_DOOR: (), "no-orca": (), "layouts": (), "phone-wobble": (), "touch-drag": (), "selection": ()}),
    (("packages/side-pane/*", "packages/chat-lifecycle/*", "packages/orca-client/src/orca-tree.ts",
      "packages/orca-client/src/useOrcaTree.ts", "packages/orca-client/src/tree-settle.ts"),
     {"fire-e2e": ("load",), "two-door": (), APP_DOOR: (), "no-orca": (), "layouts": (), "phone-wobble": (),
      "ipad-edges": ()}),
    # the rail's apps and Orca's meter: whether Orca is there decides what they draw
    (("packages/orca-client/src/homes.ts", "packages/orca-client/src/usage-api.ts", "packages/orca-client/src/offers.ts"),
     {"fire-e2e": ("load",), "no-orca": ()}),
    (("packages/orca-client/src/useChatWatch.ts",), {"fire-e2e": ("load", "conversation"), "two-door": ()}),
    (("packages/orca-client/src/companion-api.ts", "packages/orca-client/src/orca/*"), {"fire-e2e": SCENARIOS}),
    (("packages/orca-client/*",), {"fire-e2e": ("load",)}),
    # popovers under the iPad's keyboard (html[data-keyboard]) stay popovers
    (("packages/ui/src/overlay-skin.css",), {"fire-e2e": ("load",), APP_DOOR: (), "ipad-keyboard": ()}),
    (("packages/tokens/*", "packages/ui/*"), {"fire-e2e": ("load",), APP_DOOR: (), "selection": ()}),
    (("apps/fire/index.html",), {"fire-e2e": ("load",), "ipad-keyboard": (), "web-pictures": ()}),
    (("apps/fire/src/*", "packages/fire-floor/src/*"), {"fire-e2e": ("load",)}),
    *([(tuple(f"{folder}/*" for folder in APP_FOLDERS), {APP_DOOR: (), APP_CHAT: ()})] if APP_FOLDERS else []),
    (("packages/saint-elmo-contract/*",), {}),
]


#: The walk (tools/ui-gate/walk.mjs) runs for a change to the composer, the panes, the rail or the side pane, or the Orca
#: bridge, whatever other rule the file takes (a light check that looks like real use). Its own
#: files run it alone (a rule above).
WALK_CODE = ("packages/composer-voice/*", "packages/transcript/src/orca/components/tab-group/*",
             "packages/transcript/src/orca/components/tab-bar/*", "packages/transcript/src/orca/store/*",
             "packages/fire-floor/src/pane-grid.ts", "packages/layout/*", "packages/side-pane/*", "packages/chat-lifecycle/*",
             "packages/fire-floor/src/orca-rail-views.tsx", "engine/fire_engine/orca_*", "packages/orca-client/*")
NOT_WALK = ("*/test/*", "*.md", "packages/composer-voice/lift/LIFT-MANIFEST.tsv")


#: The speed check (tools/ui-gate/perf.mjs) runs for a change to the window's code or styles, whatever other rule the file
#: takes (the speed check on for every UI change, once the three fixes landed). Its own files run it alone.
PERF_CODE = ("packages/side-pane/*", "packages/layout/*", "packages/orca-client/*", "packages/composer-voice/src/*",
             "packages/transcript/src/*", "apps/fire/src/*", "packages/fire-floor/src/*", "*.css")
NOT_PERF = ("*/test/*", "*.md")


#: The spacing guard (spacing_rhythm_e2e.mjs) runs for a change to any stylesheet or the rhythm tokens, whatever other rule
#: the file takes: a gap is set in CSS. Its own files run it alone (a rule above).
SPACING_CODE = ("*.css", "packages/tokens/src/presentation.ts", "packages/side-pane/src/bot-page/*", "packages/side-pane/src/TreeView.tsx")
NOT_SPACING = ("*/test/*", "*.md", "packages/composer-voice/lift/*", *(f"{folder}/*" for folder in APP_FOLDERS))


#: The squeezed-text check (tools/check-squeeze.mjs) runs for what draws words, and for the engine's failure sentences.
SQUEEZE_CODE = ("packages/*.css", "packages/*.tsx", "apps/fire/src/*", "apps/fire/tests/surfaces/*", "packages/tokens/src/*",
                "engine/fire_engine/boxes/said.py")
NOT_SQUEEZE = ("*/test/*", "*/tests/*.test.*", "packages/composer-voice/lift/*")


#: The iPad and iPhone pass (tools/ui-gate/tablet.mjs) runs for what draws the page on a tablet or a phone: the safe
#: areas, the foot, the sheet, the phone mark, the composer's phone rules, the band's colours, the page following the Mac.
TABLET_CODE = ("packages/side-pane/src/shell.css", "packages/side-pane/src/usage.css", "packages/side-pane/src/phone.ts",
               "packages/side-pane/src/CompanionShell.tsx", "packages/side-pane/src/UsageMeter.tsx",
               "packages/composer-voice/src/composer-fit.css", "packages/composer-voice/src/composer-attachments.css",
               "packages/composer-voice/src/ChatFloor.tsx", "packages/ui/src/overlay-skin.css", "packages/ui/src/page-follow.ts",
               "packages/ui/src/client-platform.ts", "packages/tokens/src/*", "apps/fire/src/main.tsx",
               "engine/fire_engine/update_routes.py")


#: The worker chip's suite runs for a change to the chip, its prompts, its lifted logic or the way its reads and the
#: person's writes travel (the engine's routes, the live hub and its sidecar), whatever other rule the file takes.
WORKER_CHIP_CODE = ("apps/fire/tests/e2e/*worker_chip*", "packages/orca-chat/*", "packages/composer-voice/src/WorkerChip.tsx",
                    "packages/composer-voice/src/WorkerApprovals.tsx", "packages/composer-voice/src/ChatFloor.tsx",
                    "packages/transcript/src/orca/native-chat-worker-dock.css", "packages/orca-client/src/worker-writes.ts",
                    "packages/orca-client/src/orca-live.ts", "packages/orca-client/src/chat-requests.ts",
                    "engine/fire_engine/orca_requests.py", "engine/fire_engine/orca_live.py",
                    "engine/fire_engine/orca_live_sidecar.cjs", "engine/fire_engine/crew.py")
NOT_WORKER_CHIP = ("*/test/*", "*/tests/*.test.ts", "*.md", "packages/orca-chat/lift/LIFT-MANIFEST.tsv")


#: The agent switch's suite runs for a change to the switch: its lifted rules, the popover, the pick's client, the
#: engine's pick and sends, and the harness-switched divider; and for the popover's CLI update section (its client and
#: the list's top).
AGENT_SWITCH_CODE = ("apps/fire/tests/e2e/*agent_switch*", "packages/orca-chat/*", "engine/fire_engine/agent_pick.py",
                     "engine/fire_engine/orca_chat.py", "engine/fire_engine/orca_requests.py",
                     "packages/orca-client/src/agent-pick.ts", "packages/orca-client/src/cli-update.ts",
                     "packages/ui/src/orca/components/native-chat/ModelChoiceList.tsx",
                     "packages/transcript/src/orca/components/native-chat/ChatSettingsPicker.tsx",
                     "packages/transcript/src/orca/native-chat.css", "packages/transcript/src/orca/shared/native-chat-notice.ts")


#: The needs-input suite runs for a change to Orca's alerts as Fire carries them: the engine's events, the page's
#: notifications, and the body Orca's code writes.
NEEDS_INPUT_CODE = ("apps/fire/tests/e2e/*needs_input*", "engine/fire_engine/fire_notifications.py",
                    "packages/fire-floor/src/notifications/*", "packages/orca-chat/src/notification-body.ts",
                    "packages/orca-chat/lift/src/main/ipc/notifications/*", "packages/orca-chat/lift/src/shared/markdown/*")


#: The account-switch suite runs for a change to Orca's account-switch notes and holds as Fire carries them.
ACCOUNT_SWITCH_CODE = ("apps/fire/tests/e2e/*account_switch*", "packages/orca-chat/src/account-switch.ts",
                       "packages/orca-chat/lift/src/shared/agent-session/journal/automatic-switch-note.ts",
                       "packages/orca-chat/lift/src/shared/native-chat/transcript/notices/agent-account-switch-notice.ts",
                       "packages/orca-chat/lift/src/shared/native-chat/transcript/continuation/*",
                       "packages/transcript/src/orca/shared/native-chat-notice.ts",
                       "packages/transcript/src/orca/shared/native-chat-transcript-layout.ts",
                       "packages/transcript/src/orca/components/native-chat/OrcaNoticeRow.tsx",
                       "packages/transcript/src/orca/native-chat-notices.css",
                       "packages/transcript/src/OrcaConversationTranscript.tsx",
                       "packages/orca-client/src/companion-api.ts", "packages/orca-client/src/orca-live.ts",
                       "packages/composer-voice/src/ChatFloor.tsx")

#: The automation-run suite runs for a change to how a queued card reads an automation's run and whether it is editable.
AUTOMATION_RUN_CODE = ("apps/fire/tests/e2e/*automation_run*", "packages/orca-chat/src/automation-run-card.ts",
                       "packages/orca-chat/lift/src/shared/automations/automation-run-message.ts",
                       "packages/orca-chat/lift/src/shared/native-chat/input/queued-messages/queued-message-edit.ts",
                       "packages/transcript/src/orca/shared/queued-cards.ts",
                       "packages/transcript/src/orca/components/native-chat/queue/*")
#: The plan-prompt suite runs for a change to how a send starting with /plan or /default is read and sent.
PLAN_PROMPT_CODE = ("apps/fire/tests/e2e/*plan_prompt*", "packages/orca-chat/src/interaction-command.ts",
                    "packages/orca-chat/lift/src/shared/agent-session/options/permissions/agent-session-interaction-mode.ts",
                    "packages/composer-voice/src/LiveChatControls.tsx", "packages/orca-client/src/chat-settings.ts")
#: The command-dot suite runs for a change to a background task row's state mark.
COMMAND_DOT_CODE = ("apps/fire/tests/e2e/*command_dot*",
                    "packages/transcript/src/orca/components/native-chat/OrcaNoticeRow.tsx",
                    "packages/transcript/src/orca/components/native-chat/WorkRow.tsx",
                    "packages/transcript/src/orca/native-chat-notices.css")

#: The context-usage suite runs for a change to the composer's context readout or the facts it reads.
CONTEXT_USAGE_CODE = ("apps/fire/tests/e2e/*context_usage*", "packages/orca-chat/src/context-usage.ts",
                      "packages/orca-chat/lift/src/shared/agent-session/conversation-context/*",
                      "packages/orca-chat/lift/src/shared/native-chat/native-chat-context-usage-summary.ts",
                      "packages/transcript/src/orca/components/native-chat/ChatContextUsage.tsx",
                      "packages/orca-client/src/live-usage.ts", "engine/fire_engine/orca_live.py")


#: The same-as-orca suite runs for a change to what a chat's cards and rows are drawn from, in Orca's chats or another app's.
SAME_AS_ORCA_CODE = ("apps/fire/tests/e2e/*same_as_orca*", "engine/connections/*", "engine/saint_elmo_kit/*",
                     "engine/fire_engine/homes/*", "engine/fire_engine/world_home.py", "engine/fire_engine/acp_*.py",
                     "engine/fire_engine/connection_features.py", "engine/tests/real_acp_apps.py", "engine/tests/recordings/*",
                     "engine/tests/fake_apps/*acp*.py", "engine/tests/fake_apps/*gateway*.py", "engine/tests/fake_apps/made_up_model.py", "engine/fire_engine/orca_requests.py", "engine/fire_engine/orca_chat.py", "engine/fire_engine/lane.py",
                     "engine/tests/fake_apps/scratch_codex.py", "packages/orca-client/src/*",
                     "packages/composer-voice/src/ChatFloor.tsx", "packages/composer-voice/src/WatchedPaneState.tsx",
                     "packages/transcript/src/OrcaConversationTranscript.tsx",
                     "packages/transcript/src/orca/components/native-chat/*",
                     "packages/transcript/src/orca/shared/native-chat-*")


#: The chat-history suite runs for a change to Orca's chat history row, its notice, or the reads and writes behind them.
CHAT_HISTORY_CODE = ("apps/fire/tests/e2e/*chat_history*", "packages/orca-chat/src/chat-history.ts",
                     "packages/orca-chat/lift/src/shared/workspace-cleanup/*", "packages/orca-chat/lift/src/shared/text/format-bytes.ts",
                     "packages/orca-chat/lift/src/shared/perf-notices/*", "packages/orca-chat/lift/src/renderer/src/components/perf-notices/*",
                     "packages/orca-client/src/chat-history.ts", "packages/fire-floor/src/appearance/OrcaChatHistorySetting.tsx",
                     "packages/fire-floor/src/notifications/*chat-history*", "packages/fire-floor/src/notifications/OrcaChatHistoryNotice.tsx",
                     "engine/fire_engine/orca_chat_history.py", "packages/side-pane/src/SettingsFormView.tsx")


#: The orca-person-writes suite runs for a change to how the user's answers, permission mode and terminal resumes reach Orca.
ORCA_PERSON_WRITES_CODE = ("apps/fire/tests/e2e/test_orca_person_writes.py", "engine/fire_engine/orca_chat.py",
                           "engine/fire_engine/orca_requests.py", "engine/fire_engine/orca_live.py",
                           "engine/fire_engine/orca_live_sidecar.cjs", "engine/fire_engine/orca_history.py")


#: The orca-screens suite runs for a change to a page over the chats, the forms it is made of, or what they ask of Orca.
ORCA_SCREENS_CODE = ("apps/fire/tests/e2e/*orca_screens*", "tools/orca-parity/fire_engine.py", "tools/orca-parity/make_worlds.ts",
                     "packages/side-pane/src/SectionPage.tsx", "packages/side-pane/src/section-page.css", "packages/side-pane/src/leave-page.ts",
                     "packages/side-pane/src/HomeSections.tsx", "packages/side-pane/src/CompanionShell.tsx",
                     "packages/side-pane/src/List*.tsx", "packages/side-pane/src/list-with-details.ts",
                     "packages/side-pane/src/BoardView.tsx", "packages/side-pane/src/board.*", "packages/side-pane/src/view-command.ts",
                     "packages/fire-floor/src/orca-rail-views.tsx", "packages/fire-floor/src/pane-census.ts",
                     "packages/saint-elmo-contract/world/homes/orca/*", "packages/saint-elmo-contract/world/families/automations.json",
                     "engine/fire_engine/orca_pages.py", "engine/fire_engine/orca_integrations.py", "engine/fire_engine/orca_screen_settings.py",
                     "engine/fire_engine/home_sections.py", "engine/fire_engine/rail_preferences.py")


#: The strips suite runs for a change to where an app's pages stand: what the apps declare, the rule, the strips, Settings.
STRIPS_CODE = ("apps/fire/tests/e2e/*strips*", "engine/connections/*/sections.json", "engine/connections/*/world.py",
               "engine/connections/claude-code/claude_world.py", "engine/fire_engine/home_sections.py", "engine/fire_engine/rail_preferences.py",
               "packages/side-pane/src/section-places.ts", "packages/side-pane/src/CompanionShell.tsx", "packages/side-pane/src/HomeSections.tsx",
               "packages/side-pane/src/shell.css", "packages/fire-floor/src/appearance/FireSettings.tsx", "packages/fire-floor/src/orca-rail-views.tsx")


def _strips(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in STRIPS_CODE)


def _orca_screens(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in ORCA_SCREENS_CODE)


def _chat_histories(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in CHAT_HISTORY_CODE)


def _automation_runs(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in AUTOMATION_RUN_CODE)

def _plan_prompts(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in PLAN_PROMPT_CODE)


def _command_dots(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in COMMAND_DOT_CODE)


def _context_usages(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in CONTEXT_USAGE_CODE)


#: The message box row's check runs for a change to what fills the row or draws it.
MESSAGE_BOX_ROW_CODE = ("apps/fire/tests/e2e/*message_box_row*", "apps/fire/tests/e2e/composer_row.mjs", "apps/fire/tests/e2e/app_chats.mjs",
                        "engine/tests/every_connection.py", "engine/tests/message_box_row.json", "engine/tests/real_acp_apps.py",
                        "engine/tests/recordings/*", "engine/connections/*", "engine/fire_engine/acp_*.py", "engine/fire_engine/homes/chat.py",
                        "engine/fire_engine/connection_features.py", "packages/composer-voice/src/ComposerFit.tsx",
                        "packages/composer-voice/src/composer-fit.css", "packages/composer-voice/src/ChatVoicePicker.tsx",
                        "packages/transcript/src/orca/components/native-chat/Chat*Picker.tsx",
                        "packages/transcript/src/orca/components/native-chat/ChatContextUsage.tsx")


def _message_box_rows(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in MESSAGE_BOX_ROW_CODE)


#: The request card's check runs for a change to the card, or to the room it stands in.
REQUEST_CARD_CODE = ("apps/fire/tests/e2e/*request_card*", "packages/transcript/src/orca/components/native-chat/prompts/*",
                     "packages/transcript/src/orca/native-chat-notices.css", "packages/transcript/src/orca/native-chat-worker-dock.css",
                     "packages/transcript/src/orca/native-chat.css", "packages/transcript/src/orca/components/tab-bar/tab-strip-reveal.ts",
                     "packages/composer-voice/src/composer-fit.css", "packages/composer-voice/src/WorkerApprovals.tsx",
                     "packages/composer-voice/src/LiveChatControls.tsx")


def _request_cards(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in REQUEST_CARD_CODE)


#: Every app's check of Fire's own behaviours runs for a change to one of them, or to what an app's chat gives them.
APP_BEHAVIOURS_CODE = ("apps/fire/tests/e2e/*app_behaviours*", "apps/fire/tests/e2e/app_chats.mjs", "engine/tests/every_connection.py",
                       "engine/tests/app_behaviours.json", "engine/tests/real_acp_apps.py", "engine/tests/recordings/*", "engine/connections/*",
                       "engine/fire_engine/acp_*.py", "engine/fire_engine/homes/*.py", "packages/side-pane/src/ChatFindBar.tsx",
                       "packages/side-pane/src/ChatNavigator.tsx", "engine/fire_engine/attachment_*.py", "packages/composer-voice/src/ComposerAttachments.tsx",
                       "packages/composer-voice/src/attachment-convert.ts", "packages/composer-voice/src/ConvertOfferCard.tsx",
                       "packages/composer-voice/src/LiveChatControls.tsx", "engine/fire_engine/orca_requests.py",
                       "engine/fire_engine/file_discovery.py", "engine/saint_elmo_kit/find_text.py", "packages/files/src/File[MP]*.tsx",
                       "engine/fire_engine/heard.py", "engine/fire_engine/companion_projection.py", "apps/fire/tests/e2e/made_up_voice_engine.py",
                       "packages/transcript/src/orca/components/native-chat/MessageActions.tsx", "packages/side-pane/src/PaneTabMarks.tsx",
                       "packages/transcript/src/OrcaConversationTranscript.tsx")


def _app_behaviours(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in APP_BEHAVIOURS_CODE)


def _same_as_orcas(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in SAME_AS_ORCA_CODE)


def _account_switches(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in ACCOUNT_SWITCH_CODE)


def _needs_input(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in NEEDS_INPUT_CODE)


def _agent_switches(path: str) -> bool:
    return (any(fnmatch.fnmatchcase(path, glob) for glob in AGENT_SWITCH_CODE)
            and not any(fnmatch.fnmatchcase(path, glob) for glob in NOT_WORKER_CHIP))


def _worker_chips(path: str) -> bool:
    return (any(fnmatch.fnmatchcase(path, glob) for glob in WORKER_CHIP_CODE)
            and not any(fnmatch.fnmatchcase(path, glob) for glob in NOT_WORKER_CHIP))


def _tablets(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in TABLET_CODE)


def _spaces(path: str) -> bool:
    return (any(fnmatch.fnmatchcase(path, glob) for glob in SPACING_CODE)
            and not any(fnmatch.fnmatchcase(path, glob) for glob in NOT_SPACING))


def _squeezes(path: str) -> bool:
    return (any(fnmatch.fnmatchcase(path, glob) for glob in SQUEEZE_CODE)
            and not any(fnmatch.fnmatchcase(path, glob) for glob in NOT_SQUEEZE))


def _perfs(path: str) -> bool:
    return (any(fnmatch.fnmatchcase(path, glob) for glob in PERF_CODE)
            and not any(fnmatch.fnmatchcase(path, glob) for glob in NOT_PERF))


def _walks(path: str) -> bool:
    return (any(fnmatch.fnmatchcase(path, glob) for glob in WALK_CODE)
            and not any(fnmatch.fnmatchcase(path, glob) for glob in NOT_WALK))


@dataclass
class Plan:
    #: UNIT for the whole suites, else the touched tests: page test globs, engine test files, "lift", "voice-web"
    unit: object = field(default_factory=set)
    #: suite -> the fire-e2e scenarios it runs (empty for the other suites: they run whole)
    suites: dict[str, set[str]] = field(default_factory=dict)
    reasons: list[str] = field(default_factory=list)


def _rule_for(path: str):
    for globs, pick in RULES:
        if any(fnmatch.fnmatchcase(path, glob) for glob in globs):
            return _with_apps(pick)
    return None


def _with_apps(pick):
    """A rule's pick with each role replaced by the suites that have it (none in a checkout without another app)."""
    if pick == EVERYTHING:
        return pick
    named: dict = {}
    for name, scenarios in pick.items():
        named.update({suite: () for suite in sorted(APP_SUITES[name])} if name in APP_SUITES else {name: scenarios})
    return named


#: Changing one of these runs the whole unit suites: the build, the tooling, the engine tests' shared harness.
WHOLE_UNIT = ("package.json", "package-lock.json", "tsconfig.json", "packages/composer-voice/vite-preset.ts",
              "engine/requirements*", "engine/tests/conftest.py", "engine/tests/fake_apps/*", "engine/tests/*fakes*.py",
              "engine/tests/*support*.py", "packages/composer-voice/lift/test/register-css.cjs")


#: With every change to the engine, whatever module it names: the work of a chat switch and a spoken phrase at a heavy
#: user's size (hundreds of recordings, many chats), and no long hold of the event loop. It takes a few seconds.
HEAVY_USER = "engine/tests/test_heavy_user.py"


def _engine_tests_naming(stem: str) -> set[str]:
    """The engine test files that name a module (its stem as a word): the tests a change to it can break."""
    done = subprocess.run(["git", "-C", str(ROOT), "grep", "-l", "-w", stem, "--", "engine/tests/test_*.py", "engine/tests/live/test_*.py"],
                          capture_output=True, text=True)
    return {line for line in done.stdout.splitlines() if line.strip() and "/live/" not in line}


def _unit_for(path: str) -> set[str] | None:
    """The unit tests a changed file needs; None for the whole suites."""
    if any(fnmatch.fnmatchcase(path, glob) for glob in WHOLE_UNIT):
        return None
    if fnmatch.fnmatchcase(path, "*.md") or path.startswith(("docs/", ".gate/", ".claude/", "tools/orca-client/")):
        return set()
    if fnmatch.fnmatchcase(path, "engine/tests/test_*.py"):
        return {path}
    if path.startswith("engine/") and path.endswith(".py"):
        stem = Path(path).stem
        return {HEAVY_USER} | _engine_tests_naming(Path(path).parent.name if stem == "__init__" else stem)
    if path.startswith("engine/"):
        return {HEAVY_USER} | (_engine_tests_naming(Path(path).stem) if Path(path).suffix in (".json", ".sh", ".txt", ".in") else set())
    if path.startswith("packages/composer-voice/lift/"):
        picked = {"lift", "packages/composer-voice/lift/test/*.test.*"}
        if "/voice-web/" in path:
            picked.add("voice-web")
        return picked
    parts = path.split("/")
    if parts[0] in ("packages", "apps") and len(parts) > 2:
        if parts[2] == "test":
            return {path} if ".test." in parts[-1] else {f"{parts[0]}/{parts[1]}/test/*.test.*"}
        if parts[2] == "tests":
            return set()  # an app's e2e harness: the e2e rules cover it
        return {f"{parts[0]}/{parts[1]}/test/*.test.*"}
    if parts[0] == "tools":
        return {"tools/test/*.test.*"} if parts[1] in ("check-generic.mjs", "generic-baseline.json", "check-boundary.mjs", "test") else set()
    return set()


def unit_commands(picked: Plan) -> list[str]:
    """The unit lines: the names check always, then the touched page tests, engine tests, lift and voice-web."""
    if picked.unit == UNIT:
        return [NAMES_CHECK, "npm test", "npm run test:voice-web", *LIFT_CHECK, ".venv/bin/python -m pytest engine/tests -q -p no:cacheprovider"]
    lines = [NAMES_CHECK]
    page = sorted(u for u in picked.unit if u.startswith(("packages/", "apps/", "tools/")) and (ROOT / u.split("*")[0]).exists())
    if page:
        lines.append(PAGE_TESTS + " " + " ".join(f"'{glob}'" for glob in page))
    engine = sorted(u for u in picked.unit if u.startswith("engine/"))
    if engine:
        lines.append(".venv/bin/python -m pytest " + " ".join(engine) + " -q -p no:cacheprovider")
    if "voice-web" in picked.unit:
        lines.append("npm run test:voice-web")
    if "lift" in picked.unit:
        lines.extend(LIFT_CHECK)
    return lines


def plan(files: list[str], *, everything: bool = False) -> Plan:
    picked = Plan()

    def take(pick) -> None:
        items = {name: SCENARIOS if name == "fire-e2e" else () for name in SUITES} if pick == EVERYTHING else pick
        for name, scenarios in items.items():
            picked.suites.setdefault(name, set()).update(scenarios)

    if everything:
        take(EVERYTHING)
        picked.unit = UNIT
        picked.reasons.append("--all: every suite, every scenario, the whole unit suites")
        return picked
    counts = False
    for path in files:
        unit = _unit_for(path)
        if unit is None:
            picked.unit = UNIT
        elif picked.unit != UNIT:
            picked.unit |= unit
        counts = counts or any(fnmatch.fnmatchcase(path, glob) for glob in COUNT_CODE)
        pick = _rule_for(path)
        if pick is None:
            take({"fire-e2e": ("load",)})
            picked.reasons.append(f"{path}: no rule knows it: its unit tests and fire-e2e[load] (add a rule if it needs more)")
        elif not pick:
            picked.reasons.append(f"{path}: no e2e")
        elif pick == EVERYTHING:
            counts = True
            take(pick)
            picked.reasons.append(f"{path}: everything")
        else:
            take(pick)
            names = ["fire-e2e[" + " ".join(s for s in SCENARIOS if s in pick["fire-e2e"]) + "]"
                     if name == "fire-e2e" else name for name in pick]
            picked.reasons.append(f"{path}: {', '.join(names)}")
        if _worker_chips(path) and "worker-chip" not in picked.suites:
            take({"worker-chip": ()})
            picked.reasons.append(f"{path}: the worker chip (its page, its lifted logic, its reads and the person's writes)")
        if _needs_input(path) and "needs-input" not in picked.suites:
            take({"needs-input": ()})
            picked.reasons.append(f"{path}: a needs-input alert (the engine's event, the page's notification, Orca's body)")
        if _account_switches(path) and "account-switch" not in picked.suites:
            take({"account-switch": ()})
            picked.reasons.append(f"{path}: Orca's account-switch notes and hold (the switching line, the held turn)")
        if _automation_runs(path) and "automation-run" not in picked.suites:
            take({"automation-run": ()})
            picked.reasons.append(f"{path}: a queued automation run (Orca's run record, its name, no Edit)")
        if _plan_prompts(path) and "plan-prompt" not in picked.suites:
            take({"plan-prompt": ()})
            picked.reasons.append(f"{path}: /plan <prompt> (Orca's parser, the mode set first, the prompt sent alone)")
        if _command_dots(path) and "command-dot" not in picked.suites:
            take({"command-dot": ()})
            picked.reasons.append(f"{path}: a background task row's light")
        if _context_usages(path) and "context-usage" not in picked.suites:
            take({"context-usage": ()})
            picked.reasons.append(f"{path}: the composer's context readout (Orca's selector, its words, its card)")
        if _message_box_rows(path) and "message-box-row" not in picked.suites:
            take({"message-box-row": ()})
            picked.reasons.append(f"{path}: the message box's control row, for every app")
        if _request_cards(path) and "request-card" not in picked.suites:
            take({"request-card": ()})
            picked.reasons.append(f"{path}: the card an agent asks with (its question and answers in view together)")
        if _app_behaviours(path) and "app-behaviours" not in picked.suites:
            take({"app-behaviours": ()})
            picked.reasons.append(f"{path}: Fire's own behaviours, for every app")
        if _same_as_orcas(path) and "same-as-orca" not in picked.suites:
            take({"same-as-orca": ()})
            picked.reasons.append(f"{path}: an app connected on its own shows what it shows through Orca")
        if _orca_screens(path) and "orca-screens" not in picked.suites:
            take({"orca-screens": ()})
            picked.reasons.append(f"{path}: Orca's five pages over the chats (their forms, their data, their way in and back)")
        if _strips(path) and "strips" not in picked.suites:
            take({"strips": ()})
            picked.reasons.append(f"{path}: where each app's pages stand (the strips, Settings)")
        if _chat_histories(path) and "chat-history" not in picked.suites:
            take({"chat-history": ()})
            picked.reasons.append(f"{path}: Orca's chat history row and notice (its reads, its writes, Free up space)")
        if path in ORCA_PERSON_WRITES_CODE and "orca-person-writes" not in picked.suites:
            take({"orca-person-writes": ()})
            picked.reasons.append(f"{path}: the answers, permission mode and terminal resumes Orca takes from the user")
        if _agent_switches(path) and "agent-switch" not in picked.suites:
            take({"agent-switch": ()})
            picked.reasons.append(f"{path}: the agent switch (its lifted rules, the popover, the pick and its sends)")
        if _walks(path) and "walk" not in picked.suites:
            take({"walk": ()})
            picked.reasons.append(f"{path}: the walk (the composer, the panes, the rail, the side pane or the Orca bridge)")
        if _spaces(path) and pick != {} and "spacing" not in picked.suites:
            take({"spacing": ()})
            picked.reasons.append(f"{path}: the spacing guard (a stylesheet or the rhythm tokens)")
        if _squeezes(path) and pick != {} and "squeeze" not in picked.suites:
            take({"squeeze": ()})
            picked.reasons.append(f"{path}: the squeezed-text check (what draws words, or what a failure says)")
        if _tablets(path) and "tablet" not in picked.suites:
            take({"tablet": ()})
            picked.reasons.append(f"{path}: the iPad and iPhone pass (what draws the page on a tablet or a phone)")
        if _perfs(path) and pick != {} and "perf" not in picked.suites:
            take({"perf": ()})
            picked.reasons.append(f"{path}: the speed check (the window's code or styles)")
    fire = picked.suites.get("fire-e2e")
    if fire and not counts and fire & COUNT_SCENARIOS:
        fire -= COUNT_SCENARIOS
        if not fire:
            fire.add("load")
        picked.reasons.append("no queue, turn, stop or steer code changed: no count-to-one-hundred scenarios")
    return picked


def commands(picked: Plan) -> list[str]:
    """One pytest line per suite, in SUITES order; Fire's main suite carries its scenarios."""
    lines = []
    for name, suite in SUITES.items():
        if name not in picked.suites:
            continue
        line = f".venv/bin/python -m pytest {suite.path} -q -s -p no:cacheprovider"
        if name == "fire-e2e" and picked.suites[name] != set(SCENARIOS):
            line = f'FIRE_E2E_SCENARIOS="{" ".join(s for s in SCENARIOS if s in picked.suites[name])}" ' + line
        lines.append(line)
    return lines


def changed_files(base: str) -> list[str]:
    def git(*args: str) -> list[str]:
        done = subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True, text=True, check=True)
        return [line for line in done.stdout.splitlines() if line.strip()]
    return sorted(set(git("diff", "--name-only", base)) | set(git("ls-files", "--others", "--exclude-standard")))


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Which tests a change needs.")
    parser.add_argument("files", nargs="*", help="changed files, relative to the repo root")
    parser.add_argument("--base", help="take the files from `git diff <base>` plus untracked files")
    parser.add_argument("--all", action="store_true", help="everything (a go-live bundle)")
    parser.add_argument("--commands", action="store_true", help="print only the pytest lines")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    files = changed_files(args.base) if args.base else args.files
    picked = plan(files, everything=args.all)
    if args.json:
        print(json.dumps({"unit": sorted(picked.unit), "unit_commands": unit_commands(picked), "suites": {k: sorted(v) for k, v in picked.suites.items()},
                          "commands": commands(picked), "reasons": picked.reasons}, indent=2))
        return 0
    if args.commands:
        print("\n".join(unit_commands(picked) + commands(picked)))
        return 0
    print("Unit: " + ("the whole suites" if picked.unit == UNIT else ", ".join(sorted(picked.unit)) or "the names check only"))
    print("E2E: " + (", ".join(picked.suites) if picked.suites else "none"))
    if "fire-e2e" in picked.suites:
        chosen = [s for s in SCENARIOS if s in picked.suites["fire-e2e"]]
        print(f"  fire-e2e scenarios ({len(chosen)} of {len(SCENARIOS)}): {' '.join(chosen)}")
    print("Why:")
    for why in picked.reasons:
        print(f"  {why}")
    print("Run:")
    for line in unit_commands(picked) + commands(picked):
        print(f"  {line}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
