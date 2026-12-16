"""Fire's install window in Finder. dmgbuild puts dmg-background@2x.png beside the 1x picture for Retina screens."""
import os

app = defines["app"]
format = "UDZO"
filesystem = "HFS+"
files = [(app, "Fire.app")]
symlinks = {"Applications": "/Applications"}
# The volume wears Fire's icon. dmgbuild's badge_icon needs pyobjc's Quartz and, without it, leaves no icon and says nothing.
icon = os.path.join(app, "Contents", "Resources", "AppIcon.icns")
background = defines["background"]
window_rect = ((200, 120), (660, 368))
icon_locations = {"Fire.app": (180, 160), "Applications": (480, 160)}
icon_size = 128
text_size = 14
default_view = "icon-view"
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
# Do not set hide_extensions on the signed app: dmgbuild implements it by
# adding com.apple.FinderInfo, which strict codesign rejects after copying.
hide_extensions = []
include_icon_view_settings = True
include_list_view_settings = False
