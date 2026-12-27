import WebKit

/// Fire keeps hearing with the screen off or another app in front, in a web view. Three things together:
/// 1. the app may run for sound in the background (Info.plist, UIBackgroundModes `audio`): without it WebKit mutes the
///    microphone the moment the page is hidden;
/// 2. the page is told the app keeps its voice in the background (`voice.background`, as the Mac app says): without it
///    Fire's own page lets go of the microphone and mutes the reply when it is hidden;
/// 3. the page says its sound is `play-and-record` while the microphone is on: without it WebKit interrupts the page's
///    audio as Fire leaves the screen, and the page has to start it again.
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
        var opens = "", counts = "", settled = "", sound = "", spoken = "", asked = "", ended: String?, muted = "", hears = ""
    }

    /// The page's side. It wraps the call Fire's page already makes for the microphone and changes none of its answers.
    static func script(_ test: Test) -> String {
        """
        (() => {
          if (location.protocol !== 'https:' || !navigator.mediaDevices) return;
        \(test.opens)  const live = new Set();
          let asking = 0, voice = false\(test.counts);

          // The sound's kind follows the microphone: play-and-record while it is on, the page's own choice when off.
          // It stays while Fire's voice is on, so a microphone opened again underneath it (new headphones) keeps it.
          const settle = () => {
            const on = live.size > 0, kind = on || asking || voice ? 'play-and-record' : 'auto';
            const sound = navigator.audioSession;
            if (sound && sound.type !== kind) sound.type = kind;
        \(test.settled)  };
        \(test.sound)
          window.fireShell ??= Object.freeze({
            version: 1, capabilities: Object.freeze(['voice.background']),
            send: async (message) => {
              if (message?.type === 'voice.state') {
        \(test.spoken)        voice = !!message.active;
                settle();
              }
              return { visible: !document.hidden };
            },
          });

          const devices = navigator.mediaDevices, ask = devices.getUserMedia.bind(devices);
          devices.getUserMedia = async (wants) => {
            if (!wants?.audio) return ask(wants);
            asking += 1;
            settle();
        \(test.asked)    try {
              const stream = await ask(wants);
              for (const track of stream.getAudioTracks()) {
                const stop = track.stop.bind(track), over = () => { live.delete(track); settle(); };
                track.stop = () => { stop(); over(); };
                track.addEventListener('ended', \(test.ended ?? "over"));
        \(test.muted)        live.add(track);
              }
              return stream;
            } finally {
              asking -= 1;
              settle();
            }
          };
        \(test.hears)})();
        """
    }
}
