"""A shard's time budget, the cap on Workday boards in flight, and Workday wrapping up when time is up."""

import asyncio
import time
import unittest

from rolearch_worker import run
from rolearch_worker.models import Company, OutOfTime
from rolearch_worker.sources import workday


class FakeStore:
    def __init__(self):
        self.recorded = []

    def hours_since_ok(self, c):
        return None

    def described_ids(self, c):
        return set()

    def known_urls(self, c):
        return {}

    def previous_count(self, c):
        return 0

    def new_ids(self, c, ids):
        return set()

    def save(self, c, jobs):
        self.recorded.append(c.key)
        return 0, 0, 0

    def record_error(self, c, error):
        self.recorded.append(c.key)


class TimeBudget(unittest.TestCase):
    def setUp(self):
        self.saved = dict(run.SOURCES), run.STOP_GRACE

    def tearDown(self):
        run.SOURCES.clear()
        run.SOURCES.update(self.saved[0])
        run.STOP_GRACE = self.saved[1]
        workday.STOP_AT = None

    def test_no_board_starts_after_the_budget_and_skipped_boards_are_not_recorded(self):
        async def slow(http, c):
            await asyncio.sleep(0.3)
            return []

        run.SOURCES["fake"] = slow
        cos = [Company(f"C{i}", "US", "fake", f"c{i}") for i in range(3)]
        store = FakeStore()
        res = asyncio.run(run.pull_all(cos, store, concurrency=1, start_minutes=0.5 / 60))
        self.assertEqual([r.error for r in res], ["", "", run.LEFT_FOR_NEXT_RUN])
        self.assertEqual(store.recorded, ["fake:c0", "fake:c1"])  # c2 keeps its old last_run_at
        self.assertTrue(run.left_over(res[2]))

    def test_boards_still_running_at_the_hard_stop_are_stopped(self):
        async def endless(http, c):
            await asyncio.sleep(60)
            return []

        async def quick(http, c):
            return []

        run.SOURCES["endless"], run.SOURCES["quick"] = endless, quick
        run.STOP_GRACE = 0.2
        cos = [Company("Slow", "US", "endless", "s"), Company("Fast", "US", "quick", "f")]
        t0 = time.monotonic()
        res = asyncio.run(run.pull_all(cos, FakeStore(), concurrency=2, stop_minutes=0))
        self.assertLess(time.monotonic() - t0, 5)
        self.assertEqual([r.error for r in res], [run.STOPPED, ""])

    def test_workday_boards_are_capped_and_others_keep_going(self):
        live, peak, order = 0, 0, []

        async def wd(http, c):
            nonlocal live, peak
            live += 1
            peak = max(peak, live)
            await asyncio.sleep(0.1)
            live -= 1
            order.append(c.token)
            return []

        async def other(http, c):
            order.append(c.token)
            return []

        run.SOURCES["workday"], run.SOURCES["greenhouse"] = wd, other
        cos = [Company(f"W{i}", "US", "workday", f"w{i}") for i in range(4)] + [Company("G", "US", "greenhouse", "g")]
        res = asyncio.run(run.pull_all(cos, FakeStore(), concurrency=4, workday_boards=1))
        self.assertEqual(peak, 1)
        self.assertFalse(any(r.error for r in res))
        self.assertLess(order.index("g"), order.index("w1"))  # the other board didn't wait behind Workday's queue

    def test_out_of_time_source_is_left_for_next_run(self):
        async def late(http, c):
            raise OutOfTime()

        run.SOURCES["late"] = late
        store = FakeStore()
        res = asyncio.run(run.pull_all([Company("L", "US", "late", "l")], store))
        self.assertEqual(res[0].error, run.LEFT_FOR_NEXT_RUN)
        self.assertEqual(store.recorded, [])


class WorkdayStop(unittest.TestCase):
    def tearDown(self):
        workday.STOP_AT = None

    def test_nothing_read_when_time_is_up_raises_out_of_time(self):
        workday.STOP_AT = time.monotonic() - 1
        with self.assertRaises(OutOfTime):
            asyncio.run(workday.fetch(None, Company("Acme", "US", "workday", "acme|wd1|ext")))

    def test_time_up_mid_board_keeps_what_was_read_as_partial(self):
        class Http:
            calls = 0

            async def post_json(self, url, body, attempts=1):
                Http.calls += 1
                workday.STOP_AT = time.monotonic() - 1  # time runs out after the first page
                posts = [{"externalPath": f"/job/x_{body['offset'] + i}", "title": "Clerk"} for i in range(20)]
                return {"total": 100, "jobPostings": posts}

            async def json(self, url, attempts=1):
                raise AssertionError("no descriptions after time is up")

        co = Company("Acme", "US", "workday", "acme|wd1|ext")
        raws = asyncio.run(workday.fetch(Http(), co))
        self.assertEqual((Http.calls, len(raws), co.partial), (1, 20, True))


if __name__ == "__main__":
    unittest.main()
