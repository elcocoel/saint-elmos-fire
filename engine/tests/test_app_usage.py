"""The connected apps' own limits (fire_engine/app_usage.py): who is asked, how often, and what stays on the strip."""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

from conftest import run
from fire_engine.app_usage import GAP_S, READ_S, REST_S, AppUsage
from fire_engine.orca_chat import OrcaCallError
from saint_elmo_kit import usage as shape

READING = shape.account(shape.limits("codex", weekly=shape.window(40, shape.WEEK_MINUTES), read_at_ms=5))
NOBODY = shape.account(refused="Nobody is signed in.")


class World:
    def __init__(self, **answers) -> None:
        self.answers, self.links, self.asked, self.now, self.changes = answers, {}, [], 0.0, 0
        self.links = {home: object() for home in answers}
        self.usage = AppUsage(SimpleNamespace(usage_homes=lambda: dict(self.links), home_usage=self.read), self.changed,
                              clock=lambda: self.now)

    async def read(self, home, refresh):
        self.asked.append(home)
        answer = self.answers[home]
        if isinstance(answer, asyncio.Event):
            await answer.wait()
            return READING
        if isinstance(answer, Exception):
            raise answer
        return answer

    def changed(self):
        self.changes += 1

    async def look(self, after=0.0):
        self.now += after
        self.usage.look()
        await self.usage.settled()


def test_an_app_that_says_no_is_asked_again_rarely_and_at_once_after_a_sign_in():
    async def scenario():
        world = World(codex=NOBODY)
        for _ in range(500):  # every change of the chat lists looks again
            await world.look(0.01)
        assert len(world.asked) == 1 and world.usage.views() == {}
        await world.look(READ_S)
        assert len(world.asked) == 2
        await world.look(READ_S)
        assert len(world.asked) == 2  # twice as long now
        await world.look(READ_S)
        assert len(world.asked) == 3
        for _ in range(4):
            await world.look(REST_S)  # and never longer than this
        assert len(world.asked) == 7
        world.answers["codex"] = READING
        world.now += GAP_S
        world.usage.heard("codex")
        await world.usage.settled()
        assert len(world.asked) == 8 and world.usage.views()["codex"]["rateLimits"]["codex"]["weekly"]["usedPercent"] == 40
        world.answers["codex"] = NOBODY  # signed out: its numbers are nobody's now
        world.now += GAP_S
        world.usage.heard("codex")
        await world.usage.settled()
        assert world.usage.views() == {}
        await world.usage.close()

    run(scenario())


def test_an_app_that_says_changed_in_a_loop_is_not_asked_in_a_loop():
    async def scenario():
        world = World(codex=READING)
        await world.look()
        for _ in range(100):
            world.now += 0.01
            world.usage.heard("codex")
            await world.usage.settled()
        assert len(world.asked) == 1
        await world.look(GAP_S)
        assert len(world.asked) == 2
        await world.usage.close()

    run(scenario())


def test_a_slow_app_holds_up_neither_the_strip_nor_another_app():
    async def scenario():
        world = World(codex=READING, slow=asyncio.Event())
        world.usage.look()
        await asyncio.sleep(0.01)
        assert list(world.usage.views()) == ["codex"]
        await world.usage.close()

    run(scenario())


def test_a_reading_stays_when_the_next_question_fails_and_keeps_its_own_time():
    async def scenario():
        world = World(codex=READING)
        await world.look()
        world.answers["codex"] = OrcaCallError("The app is busy.")
        await world.look(READ_S)
        assert len(world.asked) == 2 and world.usage.views()["codex"]["rateLimits"]["codex"]["updatedAt"] == 5
        await world.usage.close()

    run(scenario())


def test_a_new_connection_is_asked_anew_and_a_gone_one_leaves_the_strip():
    async def scenario():
        world = World(codex=NOBODY)
        await world.look()
        world.answers["codex"], world.links["codex"] = READING, object()
        await world.look(1)
        assert len(world.asked) == 2 and "codex" in world.usage.views()
        world.links = {}
        await world.look()
        assert world.usage.views() == {}
        await world.usage.close()

    run(scenario())


def test_a_reading_in_the_message_itself_needs_no_question():
    async def scenario():
        world = World(codex=NOBODY)
        await world.look()
        world.usage.heard("codex", READING)
        assert len(world.asked) == 1 and world.usage.views()["codex"]["rateLimits"]["codex"]["weekly"]["usedPercent"] == 40
        assert world.changes == 1
        await world.usage.close()

    run(scenario())


def test_an_app_without_limits_has_no_place_in_the_strip():
    async def scenario():
        world = World(opencode=shape.account(shape.limits("opencode-go")), go=shape.account(
            shape.limits("opencode-go", monthly=shape.window(3, shape.MONTH_MINUTES))))
        await world.look()
        assert world.usage.views()["opencode"]["rateLimits"] == {}
        assert list(world.usage.views()["go"]["rateLimits"]) == ["opencodeGo"]  # the key Orca has for the same account
        await world.usage.close()

    run(scenario())
