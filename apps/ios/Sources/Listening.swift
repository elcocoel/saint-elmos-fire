import WebKit

/// Fire keeps hearing with the screen off or another app in front, in a web view. Two things together:
/// 1. the app may run for sound in the background (Info.plist, UIBackgroundModes `audio`): without it WebKit mutes the
///    microphone the moment the page is hidden;
/// 2. the page is told the app keeps its voice in the background (`voice.background`, as the Mac app says): without it
///    Fire's own page lets go of the microphone and mutes the reply when it is hidden.
///
/// The page never says what kind its sound is (`navigator.audioSession.type`). WebKit takes a page that says
/// `play-and-record` for a media player, and iOS then shows Fire as a song, by its address. Left alone, WebKit knows a
/// conversation by its live microphone. The price: WebKit interrupts the page's sound once as Fire leaves the screen, and
/// the page starts it again.
///
/// It never turns the microphone on. The listening test (PocketTest.swift) writes its lines into the same script, in a
/// debug build only.
@MainActor
enum Listening {
    static func start(_ controller: WKUserContentController, test: Test = Test()) {
        controller.addUserScript(WKUserScript(source: script(test), injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    /// What the test adds, each at its own place in the script. Nothing, unless there is a test.
    struct Test {
        var opens = "", spoken = "", hears = ""
    }

    /// The page's side.
    static func script(_ test: Test) -> String {
        """
        (() => {
          if (location.protocol !== 'https:' || !navigator.mediaDevices) return;
        \(test.opens)  window.fireShell ??= Object.freeze({
            version: 1, capabilities: Object.freeze(['voice.background']),
            send: async (message) => {
        \(test.spoken)      return { visible: !document.hidden };
            },
          });

          // WebKit interrupts a sound first connected while Fire is away. The page's own start of it is still waiting
          // then, and would wait until Fire is back: the rest of a reply stayed silent. So it is started once more.
          const Sound = window.AudioContext;
          window.AudioContext = class extends Sound {
            constructor(...wants) {
              super(...wants);
              this.addEventListener('statechange', () => {
                if (document.hidden && this.state === 'interrupted') this.resume().catch(() => {});
              });
            }
          };
        \(test.hears)})();
        """
    }
}
