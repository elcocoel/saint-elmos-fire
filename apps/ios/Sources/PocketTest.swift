import AVFAudio
import UIKit
import WebKit

/// A test build only: does Fire keep hearing with the screen off or another app in front?
///
/// Two things have to hold in a web view, and a third keeps it smooth. This turns on all three:
/// 1. the app may run for sound in the background (Info.plist, UIBackgroundModes `audio`): without it WebKit mutes the
///    microphone the moment the page is hidden;
/// 2. the page is told the app keeps its voice in the background (`voice.background`, as the Mac app says): without it
///    Fire's own page lets go of the microphone and mutes the reply when it is hidden;
/// 3. the page says its sound is `play-and-record` while the microphone is on: without it WebKit interrupts the page's
///    audio as Fire leaves the screen, and the page has to start it again.
///
/// It never turns the microphone on. It writes a plain log, no words and no sound in it, to Files › On My iPhone › Fire.
@MainActor
final class PocketTest: NSObject, WKScriptMessageHandler {
    static let handler = "pocket"

    private let ours: (WKSecurityOrigin) -> Bool
    private let file: FileHandle?
    private let clock = DateFormatter()
    private var ticker: Timer?
    private var lastTick = Date()
    /// The page says the microphone is on: a track is live.
    private var on = false
    private var hearing = false
    /// When the page last heard sound.
    private var last: Date?
    private var lastStatus = Date.distantPast
    /// Since Fire left the screen with the microphone on.
    private var away: Away?

    private struct Away {
        var since = Date()
        var heard = 0
        var longest: TimeInterval = 0
        var lastHeard = Date()
        var asleep: TimeInterval = 0
        var sent = 0
        var answers = 0
        var replies = 0
        var battery: Float
    }

    init(_ controller: WKUserContentController, ours: @escaping (WKSecurityOrigin) -> Bool) {
        self.ours = ours
        let url = URL.documentsDirectory.appending(path: "listening-log.txt")
        if !FileManager.default.fileExists(atPath: url.path) {
            // Written while the phone is locked.
            FileManager.default.createFile(atPath: url.path, contents: nil,
                                           attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        }
        file = try? FileHandle(forWritingTo: url)
        _ = try? file?.seekToEnd()
        clock.locale = Locale(identifier: "en_US_POSIX")
        clock.dateFormat = "HH:mm:ss"
        super.init()
        controller.addUserScript(WKUserScript(source: Self.script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        controller.add(Weak(self), name: Self.handler)
        UIDevice.current.isBatteryMonitoringEnabled = true
        watch()
        let day = Date().formatted(.iso8601.year().month().day())
        write("---- \(day) Fire build \(FireLink.build), iOS \(UIDevice.current.systemVersion), \(state)")
    }

    // MARK: What the phone does

    private func watch() {
        let center = NotificationCenter.default
        func on(_ name: Notification.Name, _ act: @escaping @MainActor (PocketTest) -> Void) {
            center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { if let self { act(self) } }
            }
        }
        on(UIApplication.didEnterBackgroundNotification) { $0.left() }
        on(UIApplication.willEnterForegroundNotification) { $0.cameBack() }
        on(UIApplication.protectedDataWillBecomeUnavailableNotification) { $0.write("phone locked") }
        on(UIApplication.protectedDataDidBecomeAvailableNotification) { $0.write("phone unlocked") }
        on(.NSProcessInfoPowerStateDidChange) { $0.write($0.state) }
        on(ProcessInfo.thermalStateDidChangeNotification) { $0.write($0.state) }
        on(AVAudioSession.routeChangeNotification) { $0.write("sound goes through \($0.route)") }
    }

    private func left() {
        write("Fire left the screen, microphone \(on ? "on" : "off"), \(state)")
        away = on ? Away(battery: UIDevice.current.batteryLevel) : nil
    }

    private func cameBack() {
        write("Fire is back on the screen, \(state)")
        guard var trip = away else { return }
        away = nil
        let now = Date()
        trip.longest = max(trip.longest, now.timeIntervalSince(trip.lastHeard))
        let seconds = Int(now.timeIntervalSince(trip.since))
        // Fire's page sends 512 samples at 16,000 a second: 125 pieces in 4 s. Far fewer means sound was lost.
        let expected = seconds * 125 / 4
        let result = if trip.heard * 2 < seconds { "STOPPED LISTENING" }
            else if trip.longest >= 5 || trip.sent * 10 < expected * 9 { "KEPT LISTENING, WITH GAPS" }
            else { "KEPT LISTENING" }
        write("""
            RESULT \(result): away \(seconds) s, sound arrived in \(trip.heard) of them, \
            longest silence \(Int(trip.longest)) s, app asleep \(Int(trip.asleep)) s, \
            \(trip.sent) pieces sent to the Mac of about \(expected), \(trip.answers) answers back, \(trip.replies) pieces of speech played, \
            battery \(Self.percent(trip.battery)) to \(Self.percent(UIDevice.current.batteryLevel))
            """)
    }

    /// Once a second while the microphone is on: a page that says nothing, and an app that was put to sleep.
    private func tick() {
        let now = Date()
        let jump = now.timeIntervalSince(lastTick)
        lastTick = now
        if jump > 3 {
            away?.asleep += jump
            write("the app was asleep for \(Int(jump)) s")
        }
        if hearing, let last, now.timeIntervalSince(last) > 3 {
            hearing = false
            write("SOUND STOPPED: nothing from the page since \(clock.string(from: last))")
        }
    }

    // MARK: What the page says

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, ours(message.frameInfo.securityOrigin),
              let body = message.body as? [String: Any], let word = body["word"] as? String else { return }
        switch word {
        case "mic": microphone((body["on"] as? Bool) == true)
        case "beat": beat(body)
        case "note": if let text = body["text"] as? String { write(String(text.prefix(200))) }
        default: break
        }
    }

    private func microphone(_ now: Bool) {
        guard now != on else { return }
        on = now
        write(now ? "microphone on" : "microphone off")
        ticker?.invalidate()
        ticker = nil
        hearing = false
        last = nil
        guard now else { return }
        lastTick = Date()
        lastStatus = .distantPast
        ticker = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
    }

    private func beat(_ body: [String: Any]) {
        func number(_ key: String) -> Int { (body[key] as? NSNumber)?.intValue ?? 0 }
        let now = Date()
        let peak = (body["peak"] as? NSNumber)?.doubleValue ?? 0
        let muted = (body["muted"] as? Bool) == true
        let hears = !muted && peak > 0
        if hears != hearing {
            let gap = last.map { Int(now.timeIntervalSince($0)) }
            write(hears ? "SOUND ARRIVES\(gap.map { ", \($0) s after the last" } ?? "")"
                        : "SOUND STOPPED: \(muted ? "iOS muted the microphone" : "only silence comes in")")
            hearing = hears
        }
        if hears { last = now }
        if var trip = away {
            trip.sent += number("sent")
            trip.answers += number("answers")
            trip.replies += number("replies")
            if hears {
                trip.heard += 1
                trip.longest = max(trip.longest, now.timeIntervalSince(trip.lastHeard))
                trip.lastHeard = now
            }
            away = trip
        }
        guard now.timeIntervalSince(lastStatus) >= 10 else { return }
        lastStatus = now
        let level = peak > 0 ? "\(Int(20 * log10(peak))) dB" : "none"
        write("  level \(level), \(number("frames")) pieces heard, \(number("sent")) sent, \(number("answers")) answered, "
            + "page \((body["hidden"] as? Bool) == true ? "hidden" : "shown"), other sound "
            + (AVAudioSession.sharedInstance().isOtherAudioPlaying ? "playing" : "none"))
    }

    // MARK: The log

    private var state: String {
        let info = ProcessInfo.processInfo
        let heat = ["cool", "warm", "hot", "very hot"][min(info.thermalState.rawValue, 3)]
        return "battery \(Self.percent(UIDevice.current.batteryLevel)), Low Power Mode \(info.isLowPowerModeEnabled ? "on" : "off"), \(heat)"
    }

    private var route: String {
        let route = AVAudioSession.sharedInstance().currentRoute
        return (route.inputs + route.outputs).map(\.portType.rawValue).joined(separator: " and ")
    }

    private static func percent(_ level: Float) -> String { level < 0 ? "?" : "\(Int((level * 100).rounded()))%" }

    private func write(_ line: String) {
        #if targetEnvironment(simulator)
            NSLog("FirePhone pocket: %@", line)
        #endif
        try? file?.write(contentsOf: Data("\(clock.string(from: Date())) \(line)\n".utf8))
    }

    /// The controller keeps its handlers; this one is the link's.
    private final class Weak: NSObject, WKScriptMessageHandler {
        weak var test: PocketTest?
        init(_ test: PocketTest) { self.test = test }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            test?.userContentController(controller, didReceive: message)
        }
    }

    /// The page's side. It wraps the calls Fire's page already makes and changes none of their answers.
    private static let script = """
        (() => {
          if (location.protocol !== 'https:' || !navigator.mediaDevices) return;
          const say = (word, more) => { try { webkit.messageHandlers.\(handler).postMessage({ word, ...more }); } catch {} };
          const note = (text) => say('note', { text });
          const live = new Set();
          let asking = 0, voice = false, told = false, second = 0;
          let frames = 0, sent = 0, answers = 0, replies = 0, peak = 0;

          // The sound's kind follows the microphone: play-and-record while it is on, the page's own choice when off.
          // It stays while Fire's voice is on, so a microphone opened again underneath it (new headphones) keeps it.
          const settle = () => {
            const on = live.size > 0, kind = on || asking || voice ? 'play-and-record' : 'auto';
            const sound = navigator.audioSession;
            if (sound && sound.type !== kind) sound.type = kind;
            if (on !== told) { told = on; say('mic', { on }); }
          };
          navigator.audioSession?.addEventListener?.('statechange', () => {
            if (told && navigator.audioSession.state) note('the phone\\'s sound is ' + navigator.audioSession.state);
          });

          window.fireShell ??= Object.freeze({
            version: 1, capabilities: Object.freeze(['voice.background']),
            send: async (message) => {
              if (message?.type === 'voice.state') {
                if (voice !== !!message.active) note('Fire\\'s voice is ' + (message.active ? 'on' : 'off'));
                voice = !!message.active;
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
            if (document.hidden) note('the page asks for the microphone while hidden: iOS answers when Fire is on the screen');
            try {
              const stream = await ask(wants);
              for (const track of stream.getAudioTracks()) {
                const stop = track.stop.bind(track), over = () => { live.delete(track); settle(); };
                track.stop = () => { stop(); over(); };
                track.addEventListener('ended', () => { note('iOS ended the microphone'); over(); });
                track.addEventListener('mute', () => note('iOS muted the microphone'));
                track.addEventListener('unmute', () => note('iOS gave the microphone back'));
                live.add(track);
              }
              return stream;
            } finally {
              asking -= 1;
              settle();
            }
          };

          const heard = (event) => {
            const samples = event.inputBuffer.getChannelData(0);
            for (let i = 0; i < samples.length; i += 1) { const v = Math.abs(samples[i]); if (v > peak) peak = v; }
            frames += 1;
            const now = Date.now();
            if (now - second < 1000) return;
            second = now;
            say('beat', { frames, sent, answers, replies, peak, hidden: document.hidden,
                          muted: [...live].every((track) => track.muted) });
            frames = sent = answers = replies = peak = 0;
          };
          const Context = window.AudioContext;
          window.AudioContext = class AudioContext extends Context {
            constructor(options) {
              super(options);
              this.addEventListener('statechange', () => { if (told) note('the page\\'s audio is ' + this.state); });
            }
            createScriptProcessor(...sizes) {
              const node = super.createScriptProcessor(...sizes);
              node.addEventListener('audioprocess', heard);
              return node;
            }
          };
          const start = AudioBufferSourceNode.prototype.start;
          AudioBufferSourceNode.prototype.start = function (...when) {
            if (told && this.context.state === 'running') replies += 1;
            return start.apply(this, when);
          };

          const sockets = new WeakSet(), send = WebSocket.prototype.send;
          WebSocket.prototype.send = function (data) {
            if (typeof data === 'string' && data.startsWith('{"event":"media"')) {
              sent += 1;
              if (!sockets.has(this)) {
                sockets.add(this);
                note('connected to the Mac');
                this.addEventListener('message', (event) => {
                  if (typeof event.data === 'string' && /^\\{"event": ?"state"/.test(event.data)) answers += 1;
                });
                this.addEventListener('close', () => note('the connection to the Mac closed'));
              }
            }
            return send.call(this, data);
          };
        })();
        """
}
