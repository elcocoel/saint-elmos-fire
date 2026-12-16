"""Use the session's desktop file chooser on Wayland installations without a dialog CLI."""
import asyncio
import os
import secrets
from urllib.parse import unquote, urlsplit


async def pick_folder(start):
    from dbus_next import Message, MessageType, Variant
    from dbus_next.aio import MessageBus

    bus = await MessageBus().connect()
    portal = "org.freedesktop.portal.Desktop"
    root = "/org/freedesktop/portal/desktop"
    token = "fire_" + secrets.token_hex(12)
    request = f"{root}/request/{bus.unique_name[1:].replace('.', '_')}/{token}"
    result = asyncio.get_running_loop().create_future()

    def receive(message):
        if (message.message_type == MessageType.SIGNAL and message.path == request
                and message.interface == "org.freedesktop.portal.Request" and message.member == "Response"
                and not result.done()):
            result.set_result(message.body)

    bus.add_message_handler(receive)
    try:
        options = {"handle_token": Variant("s", token), "directory": Variant("b", True),
                   "current_folder": Variant("ay", os.fsencode(start) + b"\0")}
        answer = await bus.call(Message(destination=portal, path=root, interface="org.freedesktop.portal.FileChooser",
                                        member="OpenFile", signature="ssa{sv}", body=["", "Choose a folder", options]))
        if answer.message_type == MessageType.ERROR:
            raise OSError("The desktop could not open its folder picker")
        request = answer.body[0]
        code, fields = await asyncio.wait_for(result, timeout=900)
        if code:
            return None
        uri = urlsplit(fields["uris"].value[0])
        return unquote(uri.path) if uri.scheme == "file" and not uri.netloc else None
    finally:
        bus.disconnect()
