"""The desktop's own folder window through its portal (org.freedesktop.portal.FileChooser), on a Linux machine without a
dialog program. GNOME, KDE and the others each answer it with their own window."""
import asyncio
import logging
import os
import secrets
from urllib.parse import unquote, urlsplit

logger = logging.getLogger(__name__)
#: The portal answers the request at once (the window's own answer comes later); its service may start first.
ANSWER_S = 30.0
OPEN_S = 900.0


async def pick_folder(start, title):
    """The folder chosen, or None when cancelled; PickerFailed, in plain words, when no portal opened a window."""
    from fire_engine.desktop_platform import NO_PICKER, PickerFailed
    try:
        return await _ask(start, title)
    except PickerFailed:
        raise
    except Exception as exc:  # no session bus, no portal, no answer: the log has which
        logger.warning("folder window: %s: %s", type(exc).__name__, exc)
        raise PickerFailed(NO_PICKER) from exc


async def _ask(start, title):
    from dbus_next import Message, MessageType, Variant
    from dbus_next.aio import MessageBus
    from fire_engine.desktop_platform import PickerFailed

    bus = await asyncio.wait_for(MessageBus().connect(), ANSWER_S)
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
        answer = await asyncio.wait_for(bus.call(Message(
            destination=portal, path=root, interface="org.freedesktop.portal.FileChooser",
            member="OpenFile", signature="ssa{sv}", body=["", title, options])), ANSWER_S)
        if answer.message_type == MessageType.ERROR:
            raise OSError(f"the portal refused: {answer.error_name}")
        request = answer.body[0]
        try:
            code, fields = await asyncio.wait_for(result, timeout=OPEN_S)
        except TimeoutError:
            return None  # as a cancel, like the other pickers
        if code in (1, 2):  # Cancel, or the window closed another way (GNOME's answer to Escape); a window that cannot
            return None     # open is refused at the call
        if code:
            raise OSError(f"the portal ended with {code}")
        if not fields["uris"].value:
            return None  # Select pressed in Recent, with nothing chosen
        uri = urlsplit(fields["uris"].value[0])
        if uri.scheme != "file" or uri.netloc not in ("", "localhost"):
            raise PickerFailed("Choose a folder on this computer.")
        return unquote(uri.path)
    finally:
        bus.disconnect()


def read_keyring(asked):
    """The first secret in the login keyring that fits one of ``asked`` (each a description: name to value), as bytes; None
    when it is locked, there is none or nothing answers. It never asks the person to unlock it."""
    try:
        return asyncio.run(asyncio.wait_for(_keyring(asked), ANSWER_S))
    except Exception as exc:  # no session bus, no keyring, no answer
        logger.info("keyring: %s: %s", type(exc).__name__, exc)
        return None


async def _keyring(asked):
    from dbus_next import Message, MessageType, Variant
    from dbus_next.aio import MessageBus

    bus = await MessageBus().connect()

    async def call(member, signature, body):
        answer = await bus.call(Message(destination="org.freedesktop.secrets", path="/org/freedesktop/secrets",
                                        interface="org.freedesktop.Secret.Service", member=member, signature=signature, body=body))
        if answer.message_type == MessageType.ERROR:
            raise OSError(answer.error_name)
        return answer.body

    try:
        _, session = await call("OpenSession", "sv", ["plain", Variant("s", "")])
        for about in asked:
            open_now, _locked = await call("SearchItems", "a{ss}", [about])
            for secret in ((await call("GetSecrets", "aoo", [open_now, session]))[0].values() if open_now else ()):
                if value := bytes(secret[2]):
                    return value
        return None
    finally:
        bus.disconnect()


__all__ = ["pick_folder", "read_keyring"]
