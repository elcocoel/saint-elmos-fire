import Foundation

/// Fire's window list (FireWindows.swift): keys and numbers, closing, the Window menu's entries, the saved file and
/// what the next launch reopens where.
func testWindows(in folder: URL) throws {
    var list = FireWindows()
    precondition(FireWindows.title(number: 1) == "Fire" && FireWindows.title(number: 3) == "Fire 3")
    precondition(list.entries(focused: "main") == [.init(key: "main", number: 1, title: "Fire", focused: true)])

    // Numbers: the lowest free from 2, kept by the window while it is open.
    let a = list.open(key: "a", frame: CGRect(x: 100, y: 100, width: 900, height: 600))!
    let b = list.open(key: "b")!
    let c = list.open(key: "c")!
    precondition([a.number, b.number, c.number] == [2, 3, 4])
    list.close("b")
    precondition(list.open(key: "d")!.number == 3, "a closed window's number is the next one's")
    precondition(list.open(key: "a") == nil, "a key opens once")
    precondition(list.open(key: "main") == nil && list.open(key: "") == nil && list.open(key: "a b") == nil)
    precondition(list.open(key: String(repeating: "k", count: 65)) == nil)
    precondition(FireWindows.validKey(UUID().uuidString.lowercased()))

    // The Window menu: the main window first, then by number; the focused one ticked.
    precondition(list.entries(focused: "d").map(\.title) == ["Fire", "Fire 2", "Fire 3", "Fire 4"])
    precondition(list.entries(focused: "d").map(\.focused) == [false, false, true, false])
    precondition(list.entries(focused: nil).allSatisfy { !$0.focused })

    // Frames: full screen keeps the frame to come back to; a frame below the minimum is never saved.
    list.place("a", frame: CGRect(x: 0, y: 0, width: 1440, height: 900), fullScreen: true)
    precondition(list.window("a")?.frame == [100, 100, 900, 600] && list.window("a")?.fullScreen == true)
    list.place("a", frame: CGRect(x: 40, y: 50, width: 800, height: 500), fullScreen: false)
    precondition(list.window("a")?.frame == [40, 50, 800, 500] && list.window("a")?.fullScreen == nil)
    list.place("a", frame: CGRect(x: 40, y: 50, width: 100, height: 100), fullScreen: false)
    precondition(list.window("a")?.frame == [40, 50, 800, 500])
    list.place("nobody", frame: CGRect(x: 0, y: 0, width: 900, height: 600), fullScreen: false)

    // The limit counts the main window: a page asking in a loop stops there.
    var full = FireWindows()
    for _ in 1..<FireWindows.limit { precondition(full.open() != nil) }
    precondition(!full.canOpen && full.open() == nil && full.windows.count == FireWindows.limit - 1)

    // The saved file round-trips through the preferences folder, and a damaged one is cleaned on the way in.
    let preferences = HUDPreferences(directory: folder)
    try preferences.write(FireWindows.file, list.saved)
    let reread = FireWindows(restoring: preferences.read(FireWindows.file, as: FireWindows.Saved.self))
    precondition(reread == list)
    let damaged = FireWindows.Saved(version: 1, windows: [
        .init(key: "x", number: 2, frame: [0, 0, 900, 600], fullScreen: true),
        .init(key: "x", number: 5, frame: nil, fullScreen: nil),           // the same key again
        .init(key: "y", number: 2, frame: nil, fullScreen: nil),           // the same number again
        .init(key: "main", number: 6, frame: nil, fullScreen: nil),        // the main window's key
        .init(key: "z", number: 1, frame: nil, fullScreen: nil),           // the main window's number
        .init(key: "w", number: 7, frame: [0, 0, .infinity, 600], fullScreen: false),
    ])
    let cleaned = FireWindows(restoring: damaged)
    precondition(cleaned.windows.map(\.key) == ["x", "w"])
    precondition(cleaned.window("w")?.frame == nil && cleaned.window("w")?.fullScreen == nil)
    precondition(FireWindows(restoring: FireWindows.Saved(version: 2, windows: damaged.windows)).windows.isEmpty)
    precondition(FireWindows(restoring: nil).windows.isEmpty)
    let crowded = FireWindows.Saved(windows: (2...40).map { .init(key: "k\($0)", number: $0, frame: nil, fullScreen: nil) })
    precondition(FireWindows(restoring: crowded).windows.count == FireWindows.limit - 1)
    // A window opened after a restore takes the lowest number its restored neighbours leave.
    var restored = FireWindows(restoring: FireWindows.Saved(windows: [.init(key: "p", number: 3, frame: nil, fullScreen: nil)]))
    precondition(restored.open(key: "q")?.number == 2)

    // Reopening: a saved frame comes back while enough of it is on a screen; a display that is gone never strands it.
    let laptop = CGRect(x: 0, y: 0, width: 1440, height: 875)
    let left = CGRect(x: -1920, y: 0, width: 1920, height: 1055)
    precondition(FireWindows.restoredFrame([100, 100, 900, 600], screens: [laptop]) == CGRect(x: 100, y: 100, width: 900, height: 600))
    precondition(FireWindows.restoredFrame([-1500, 200, 900, 600], screens: [laptop, left]) != nil)
    precondition(FireWindows.restoredFrame([-1500, 200, 900, 600], screens: [laptop]) == nil, "its display is gone")
    precondition(FireWindows.restoredFrame([1300, 100, 900, 600], screens: [laptop]) == nil, "a sliver on screen is not enough")
    precondition(FireWindows.restoredFrame([1100, 100, 900, 600], screens: [laptop]) != nil)
    precondition(FireWindows.restoredFrame([0, 0, 300, 200], screens: [laptop]) == nil, "below the minimum")
    precondition(FireWindows.restoredFrame(nil, screens: [laptop]) == nil)

    // A new window: the same size, a step right and down, inside the screen.
    precondition(FireWindows.cascade(from: CGRect(x: 100, y: 200, width: 1100, height: 600), area: laptop)
                 == CGRect(x: 128, y: 172, width: 1100, height: 600))
    let corner = FireWindows.cascade(from: CGRect(x: 400, y: 0, width: 1100, height: 750), area: laptop)
    precondition(corner == CGRect(x: 340, y: 0, width: 1100, height: 750), "pushed back inside the right and bottom edges")
    let tall = FireWindows.cascade(from: CGRect(x: 0, y: 0, width: 2000, height: 1200), area: laptop)
    precondition(tall == CGRect(x: 0, y: 0, width: 1440, height: 875), "never larger than the screen")
    precondition(FireWindows.cascade(from: CGRect(x: 0, y: 500, width: 200, height: 100), area: nil)
                 == CGRect(x: 28, y: 212, width: 480, height: 360), "never smaller than the minimum")
    print("Window list, numbers, Window menu entries, saved file, cleaning, reopen frames and cascade passed.")
}
