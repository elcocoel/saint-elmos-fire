import JavaScriptCore
import XCTest

@testable import Fire

/// Listening with the screen off, without the test that watches it.
@MainActor
final class ListeningTests: XCTestCase {
    /// A page's day: the voice on, the microphone opened, a second one after new headphones, both ended, the voice off.
    private func day(_ script: String) throws -> [String] {
        let page = try XCTUnwrap(JSContext())
        page.exceptionHandler = { _, error in XCTFail("\(error!)") }
        page.evaluateScript("""
            var window = globalThis, log = [], tracks = [], document = { hidden: false }, location = { protocol: 'https:' };
            var webkit = { messageHandlers: { pocket: { postMessage() {} } } };
            class Track {
              constructor() { this.on = {}; tracks.push(this); }
              addEventListener(name, act) { (this.on[name] ??= []).push(act); }
              stop() { log.push('stopped'); }
              ends() { (this.on.ended ?? []).forEach((act) => act()); }
            }
            var navigator = {
              audioSession: { kind: 'auto', get type() { return this.kind; }, set type(kind) { this.kind = kind; log.push(kind); }, addEventListener() {} },
              mediaDevices: { getUserMedia: async (wants) => {
                if (wants.refused) throw 'refused';
                const track = new Track(); return { getAudioTracks: () => [track] };
              } },
            };
            window.AudioContext = class {};
            window.AudioBufferSourceNode = class { start() {} };
            window.WebSocket = class { send() {} };
            """)
        page.evaluateScript(script)
        for step in ["fireShell.capabilities.forEach((can) => log.push(can))",
                     "navigator.mediaDevices.getUserMedia({ video: true })",
                     "navigator.mediaDevices.getUserMedia({ audio: true, refused: true }).catch((why) => log.push(why))",
                     "navigator.mediaDevices.getUserMedia({ audio: true })", "document.hidden = true",
                     "fireShell.send({ type: 'voice.state', active: true }).then((said) => log.push('seen ' + said.visible))",
                     "tracks.at(-1).stop()", "navigator.mediaDevices.getUserMedia({ audio: true })", "tracks.at(-1).ends()",
                     "fireShell.send({ type: 'voice.state', active: false })", "log.push('end')"] { page.evaluateScript(step) }
        return page.evaluateScript("log").toArray().map { "\($0)" }
    }

    func testFireListensTheSameWithAndWithoutTheTest() throws {
        let alone = try day(Listening.script(.init()))
        XCTAssertEqual(alone, ["voice.background", "play-and-record", "auto", "refused", "play-and-record", "seen false", "stopped", "auto", "end"])
        #if DEBUG
            XCTAssertEqual(try day(Listening.script(PocketTest.watching)), alone)
        #endif
    }

    func testWithoutTheTestNothingIsNotedOrCounted() {
        let script = Listening.script(.init())
        for word in ["postMessage", "note(", "WebSocket", "AudioContext", "peak", "AudioBufferSourceNode"] {
            XCTAssertFalse(script.contains(word), word)
        }
    }
}
