import SwiftUI
import UIKit

/// The look of the app's one line over Fire's page: bone, gold, carbon, and Syne.
enum Look {
    static let bone = Color(red: 0xEF / 255, green: 0xE7 / 255, blue: 0xD6 / 255)
    static let gold = Color(red: 0xC9 / 255, green: 0xA2 / 255, blue: 0x4B / 255)
    static let carbon = Color(red: 0x1C / 255, green: 0x1B / 255, blue: 0x19 / 255)

    /// Syne SemiBold, small capitals spaced out.
    static func line(_ size: CGFloat = 11) -> Font {
        UIFont(name: "Syne-SemiBold", size: size) != nil
            ? .custom("Syne-SemiBold", fixedSize: size) : .system(size: size, weight: .semibold)
    }
}

/// The one line in its bone pill, over Fire's page.
struct LinePill<Trailing: View>: View {
    let text: String
    @ViewBuilder var trailing: Trailing

    private var words: some View {
        Text(text.uppercased())
            .font(Look.line())
            .tracking(11 * 0.18)
            .foregroundStyle(Look.carbon.opacity(0.72))
            .accessibilityIdentifier("line.text")
    }

    var body: some View {
        HStack(spacing: 12) {
            // One line when it fits; a long Mac name wraps to a second rather than cutting the sentence off.
            ViewThatFits(in: .horizontal) {
                words.lineLimit(1)
                words.lineLimit(2).fixedSize(horizontal: false, vertical: true)
            }
            trailing
        }
        .padding(.vertical, 12)
        .padding(.horizontal, 20)
        .background(RoundedRectangle(cornerRadius: 14).fill(Look.bone.opacity(0.92)))
        .shadow(color: Look.carbon.opacity(0.18), radius: 8, y: 4)
    }
}

extension LinePill where Trailing == EmptyView {
    init(text: String) { self.init(text: text) { EmptyView() } }
}

/// A small text button in the pill, in its type.
struct PillButton: View {
    let title: String
    let id: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title.uppercased())
                .font(Look.line())
                .tracking(11 * 0.18)
                .foregroundStyle(Look.carbon)
                .padding(.vertical, 6)
                .padding(.horizontal, 10)
                .background(Capsule().strokeBorder(Look.gold, lineWidth: 1))
        }
        .accessibilityIdentifier(id)
    }
}
