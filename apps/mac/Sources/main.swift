import AppKit

let application = NSApplication.shared
let delegate = MacShell()
application.setActivationPolicy(.regular)
application.delegate = delegate
application.run()
