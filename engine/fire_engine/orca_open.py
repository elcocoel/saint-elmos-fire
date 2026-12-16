"""The one way Fire opens Orca's app: Orca's settings and sign-in, Open Orca on its row, a chat, a workspace or a file.

The user's Orca profile has one host at a time (``orca_keeper``). While Fire keeps Orca's headless server, opening the
app goes through the keeper's hand-over: Fire stops the headless server it started, opens the app, waits for the app
to serve the profile, then its live connection pairs with the app's host and ``select`` picks the spot there. Without
the keeper (the switch is off, or this platform's ``orcaHost`` says Fire doesn't switch hosts) the spot is picked and
the app opened, as before.

Orca has no link that opens a settings page (1.4.282 routes only shares, bot, connector and access-request links:
``src/main/startup/deep-link-state.ts``), so the caller's one line says where to go once Orca is open.
"""

from __future__ import annotations

from fire_engine import orca_live


async def open_orca(launch, *, select=None) -> bool:
    """``launch`` opens the app the system's way (the caller's own, so a test stands in for it); ``select`` (optional)
    picks the spot over Orca's RPC. True when the spot is picked later, once the app serves the profile. Raises
    ``OrcaUnavailable`` when the profile is held by a headless server Fire didn't start."""
    from fire_engine.desktop_platform import opening_allowed
    live = orca_live.hub()
    if not opening_allowed():  # a scratch world or a test never brings the real Orca forward (FIRE_NO_OPEN)
        if select is not None:
            await select()
        return False
    if live is None or live.keeper is None:
        if select is not None:
            await select()
        await launch()
        return False
    await live.open_app(launch, select=select)
    return select is not None


__all__ = ["open_orca"]
