// Written by apps/ios/scripts/fire-look.mjs from Fire's own source. Don't edit it: change Fire, then run the script.
import CoreGraphics

/// Fire's own icons, wheel, Send, Stop and lettering, as the page draws them.
enum FireLook {
    /// One of Fire's colours, by its token's name, and how much of it.
    struct Ink: Equatable {
        let token: String, part: CGFloat
        init(_ token: String, _ part: CGFloat = 1) { (self.token, self.part) = (token, part) }
    }

    /// Fire's icons (Phosphor, regular), in a square of 256.
    enum Icon: String, CaseIterable {
        case mic, hold, dictate, plus, send, down, cross, voice
        var path: String {
            switch self {
            case .mic: "M 128 176 C 154.498 175.972 175.972 154.498 176 128 L 176 64 C 176 37.49 154.51 16 128 16 C 101.49 16 80 37.49 80 64 L 80 128 C 80.028 154.498 101.502 175.972 128 176 Z M 96 64 C 96 46.327 110.327 32 128 32 C 145.673 32 160 46.327 160 64 L 160 128 C 160 145.673 145.673 160 128 160 C 110.327 160 96 145.673 96 128 Z M 136 207.6 L 136 240 C 136 244.418 132.418 248 128 248 C 123.582 248 120 244.418 120 240 L 120 207.6 C 79.145 203.443 48.05 169.066 48 128 C 48 123.582 51.582 120 56 120 C 60.418 120 64 123.582 64 128 C 64 163.346 92.654 192 128 192 C 163.346 192 192 163.346 192 128 C 192 123.582 195.582 120 200 120 C 204.418 120 208 123.582 208 128 C 207.95 169.066 176.855 203.443 136 207.6 Z"
            case .hold: "M 56 76 C 56 42.863 82.863 16 116 16 C 149.137 16 176 42.863 176 76 C 176 80.418 172.418 84 168 84 C 163.582 84 160 80.418 160 76 C 160 51.699 140.301 32 116 32 C 91.699 32 72 51.699 72 76 C 72 80.418 68.418 84 64 84 C 59.582 84 56 80.418 56 76 Z M 196 120 C 191.333 119.995 186.74 121.16 182.64 123.39 C 180.162 115.721 174.499 109.491 167.099 106.295 C 159.7 103.099 151.283 103.247 144 106.7 L 144 76 C 144 60.536 131.464 48 116 48 C 100.536 48 88 60.536 88 76 L 88 156 L 84.18 149.87 C 76.401 136.502 59.258 131.971 45.89 139.75 C 32.522 147.529 27.991 164.672 35.77 178.04 L 65.09 228.04 C 66.43 230.694 69.131 232.385 72.103 232.433 C 75.075 232.481 77.829 230.876 79.253 228.267 C 80.677 225.658 80.538 222.474 78.89 220 L 49.6 170 C 47.362 166.282 47.305 161.646 49.451 157.875 C 51.598 154.103 55.613 151.785 59.952 151.811 C 64.292 151.837 68.279 154.203 70.38 158 L 70.52 158.23 L 89.2 188.23 C 91.085 191.271 94.759 192.691 98.198 191.708 C 101.638 190.725 104.007 187.577 104 184 L 104 76 C 104 69.373 109.373 64 116 64 C 122.627 64 128 69.373 128 76 L 128 144 C 128 148.418 131.582 152 136 152 C 140.418 152 144 148.418 144 144 L 144 132 C 144 125.373 149.373 120 156 120 C 162.627 120 168 125.373 168 132 L 168 152 C 168 156.418 171.582 160 176 160 C 180.418 160 184 156.418 184 152 L 184 148 C 184 141.373 189.373 136 196 136 C 202.627 136 208 141.373 208 148 L 208 184 C 208 205.61 200.9 220.3 200.84 220.42 C 198.867 224.372 200.469 229.175 204.42 231.15 C 205.53 231.711 206.756 232.002 208 232 C 211.031 232.002 213.803 230.291 215.16 227.58 C 215.53 226.85 224.01 209.58 224.01 184 L 224.01 148 C 224.01 140.572 221.059 133.449 215.805 128.197 C 210.552 122.946 203.428 119.997 196 120 Z"
            case .dictate: "M 87.24 52.59 C 85.921 49.784 83.1 47.993 80 47.993 C 76.9 47.993 74.079 49.784 72.76 52.59 L 8.76 188.59 C 7.544 191.177 7.799 194.216 9.431 196.563 C 11.063 198.909 13.823 200.207 16.671 199.968 C 19.519 199.728 22.024 197.987 23.24 195.4 L 39.9 160 L 120.1 160 L 136.76 195.4 C 137.976 197.987 140.481 199.728 143.329 199.968 C 146.177 200.207 148.937 198.909 150.569 196.563 C 152.201 194.216 152.456 191.177 151.24 188.59 Z M 47.43 144 L 80 74.79 L 112.57 144 Z M 200 96 C 187.24 96 177.27 99.47 170.37 106.32 C 167.366 109.452 167.406 114.408 170.461 117.49 C 173.517 120.572 178.472 120.656 181.63 117.68 C 185.43 113.91 191.63 112 200 112 C 213.23 112 224 121 224 132 L 224 135.22 C 216.901 130.47 208.542 127.956 200 128 C 177.94 128 160 144.15 160 164 C 160 183.85 177.94 200 200 200 C 208.545 200.037 216.905 197.512 224 192.75 C 224.207 197.168 227.957 200.582 232.375 200.375 C 236.793 200.168 240.207 196.418 240 192 L 240 132 C 240 112.15 222.06 96 200 96 Z M 200 184 C 186.77 184 176 175 176 164 C 176 153 186.77 144 200 144 C 213.23 144 224 153 224 164 C 224 175 213.23 184 200 184 Z"
            case .plus: "M 224 128 C 224 132.418 220.418 136 216 136 L 136 136 L 136 216 C 136 220.418 132.418 224 128 224 C 123.582 224 120 220.418 120 216 L 120 136 L 40 136 C 35.582 136 32 132.418 32 128 C 32 123.582 35.582 120 40 120 L 120 120 L 120 40 C 120 35.582 123.582 32 128 32 C 132.418 32 136 35.582 136 40 L 136 120 L 216 120 C 220.418 120 224 123.582 224 128 Z"
            case .send: "M 205.66 117.66 C 204.159 119.162 202.123 120.006 200 120.006 C 197.877 120.006 195.841 119.162 194.34 117.66 L 136 59.31 L 136 216 C 136 220.418 132.418 224 128 224 C 123.582 224 120 220.418 120 216 L 120 59.31 L 61.66 117.66 C 58.534 120.786 53.466 120.786 50.34 117.66 C 47.214 114.534 47.214 109.466 50.34 106.34 L 122.34 34.34 C 123.841 32.838 125.877 31.994 128 31.994 C 130.123 31.994 132.159 32.838 133.66 34.34 L 205.66 106.34 C 207.162 107.841 208.006 109.877 208.006 112 C 208.006 114.123 207.162 116.159 205.66 117.66 Z"
            case .down: "M 213.66 101.66 L 133.66 181.66 C 132.159 183.162 130.123 184.006 128 184.006 C 125.877 184.006 123.841 183.162 122.34 181.66 L 42.34 101.66 C 39.214 98.534 39.214 93.466 42.34 90.34 C 45.466 87.214 50.534 87.214 53.66 90.34 L 128 164.69 L 202.34 90.34 C 205.466 87.214 210.534 87.214 213.66 90.34 C 216.786 93.466 216.786 98.534 213.66 101.66 Z"
            case .cross: "M 205.66 194.34 C 208.786 197.466 208.786 202.534 205.66 205.66 C 202.534 208.786 197.466 208.786 194.34 205.66 L 128 139.31 L 61.66 205.66 C 58.534 208.786 53.466 208.786 50.34 205.66 C 47.214 202.534 47.214 197.466 50.34 194.34 L 116.69 128 L 50.34 61.66 C 47.214 58.534 47.214 53.466 50.34 50.34 C 53.466 47.214 58.534 47.214 61.66 50.34 L 128 116.69 L 194.34 50.34 C 197.466 47.214 202.534 47.214 205.66 50.34 C 208.786 53.466 208.786 58.534 205.66 61.66 L 139.31 128 Z"
            case .voice: "M 56 96 L 56 160 C 56 164.418 52.418 168 48 168 C 43.582 168 40 164.418 40 160 L 40 96 C 40 91.582 43.582 88 48 88 C 52.418 88 56 91.582 56 96 Z M 88 24 C 83.582 24 80 27.582 80 32 L 80 224 C 80 228.418 83.582 232 88 232 C 92.418 232 96 228.418 96 224 L 96 32 C 96 27.582 92.418 24 88 24 Z M 128 56 C 123.582 56 120 59.582 120 64 L 120 192 C 120 196.418 123.582 200 128 200 C 132.418 200 136 196.418 136 192 L 136 64 C 136 59.582 132.418 56 128 56 Z M 168 88 C 163.582 88 160 91.582 160 96 L 160 160 C 160 164.418 163.582 168 168 168 C 172.418 168 176 164.418 176 160 L 176 96 C 176 91.582 172.418 88 168 88 Z M 208 72 C 203.582 72 200 75.582 200 80 L 200 176 C 200 180.418 203.582 184 208 184 C 212.418 184 216 180.418 216 176 L 216 80 C 216 75.582 212.418 72 208 72 Z"
            }
        }
    }

    enum Size {
        static let modeIcon: CGFloat = 17
        static let sendIcon: CGFloat = 22
        static let plusIcon: CGFloat = 24
        static let menuIcon: CGFloat = 20
        static let voiceDown: CGFloat = 12
        static let modelDown: CGFloat = 10.4
        static let signIcon: CGFloat = 17
    }

    enum Wheel {
        static let size: CGFloat = 96, face: CGFloat = 72, icon: CGFloat = 24
        /// The ring's ticks: this many degrees of each step are drawn, from nine o'clock on, from this radius out.
        static let tick: CGFloat = 4, step: CGFloat = 5, inner: CGFloat = 21.941
        static let shadowDown: CGFloat = 4, shadowBlur: CGFloat = 12
        static let shadow = Ink("surface-overlay"), light = Ink("border-subtle"), ground = Ink("surface-card")
        static let slash: CGFloat = 32
        /// `turn`: the seconds the ring takes to go round; 0 stands still.
        struct State: Equatable { let ring: Ink?, edge: Ink, ink: Ink, turn: Double }
        static func state(_ name: String) -> State {
            switch name {
            case "aborted": .init(ring: .init("status-error"), edge: .init("status-error"), ink: .init("status-error"), turn: 0)
            case "arming": .init(ring: .init("accent"), edge: .init("accent"), ink: .init("text-primary"), turn: 0.6)
            case "held": .init(ring: .init("accent"), edge: .init("accent"), ink: .init("text-primary"), turn: 1.2)
            case "listening": .init(ring: .init("accent"), edge: .init("accent"), ink: .init("text-primary"), turn: 6)
            case "muted": .init(ring: .init("status-error"), edge: .init("status-error"), ink: .init("status-error"), turn: 0)
            case "ready": .init(ring: .init("text-tertiary", 0.45), edge: .init("text-secondary"), ink: .init("text-secondary"), turn: 0)
            case "sending": .init(ring: .init("accent"), edge: .init("accent"), ink: .init("text-primary"), turn: 0.6)
            case "transmitting": .init(ring: .init("accent"), edge: .init("accent"), ink: .init("text-primary"), turn: 1.2)
            case "unsupported": .init(ring: nil, edge: .init("border"), ink: .init("text-tertiary"), turn: 0)
            default: .init(ring: nil, edge: .init("text-secondary"), ink: .init("text-secondary"), turn: 0)
            }
        }
        /// While dictated words are on their way.
        static let transcribing: Double = 2.4
    }

    enum Send {
        static let size: CGFloat = 40
        struct State: Equatable { let edge: Ink, fill: Ink?, ink: Ink }
        static func state(_ name: String, on: Bool) -> State {
            switch name {
            case "queue": .init(edge: .init("accent"), fill: .init("accent-subtle"), ink: .init("accent"))
            case "ready": .init(edge: .init("accent"), fill: .init("accent-subtle"), ink: .init("accent"))
            case "sending": .init(edge: .init("text-tertiary"), fill: nil, ink: .init("text-secondary"))
            case "uploading": .init(edge: .init("text-tertiary"), fill: nil, ink: .init("text-secondary"))
            default: on ? .init(edge: .init("accent"), fill: nil, ink: .init("text-primary")) : .init(edge: .init("border"), fill: nil, ink: .init("text-tertiary"))
            }
        }
    }

    enum Stop {
        static let height: CGFloat = 40, mark: CGFloat = 12, markCorner: CGFloat = 0
        static let side: CGFloat = 13, gap: CGFloat = 8
        static let edge = Ink("status-error", 0.55), fill = Ink("status-error", 0.12), under = Ink("surface-muted"), ink = Ink("status-error")
        static let off: CGFloat = 0.72
    }

    /// Fire's lettering: the small capitals of the model and Stop, and the voice's name.
    enum Letter {
        static let label: CGFloat = 10.4, track: CGFloat = 0.572, labelGap: CGFloat = 8
        static let caption: CGFloat = 12, captionGap: CGFloat = 4
        static let field: CGFloat = 16, fieldLine: CGFloat = 22, item: CGFloat = 14
    }

    /// The ground of the chat in front: the background, with this much of the text's colour in it.
    enum Ground { static let tint: CGFloat = 0.04 }

    /// The listening wave: its box, and where its line runs in it.
    enum Wave {
        static let width: CGFloat = 160, height: CGFloat = 32, start: CGFloat = 4, run: CGFloat = 152, flat: CGFloat = 0.7
        static let eases: Double = 0.24
        static let line = Ink("border-subtle"), ink = Ink("text-secondary")
    }
}
