"""Run with: python dev/test_track.py"""

import json
import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / "api"), str(ROOT / "dev")]

import fake17  # noqa: E402
import track  # noqa: E402

server = fake17.start()
track.UPSTREAM = f"http://127.0.0.1:{server.server_address[1]}/track/v2.4"


def ask(key=fake17.TEST_KEY, **body):
    return track.handle(json.dumps(body), key)


def one(**body):
    status, result = ask(**body)
    assert status == 200, result
    return result["results"][0]


class TrackTest(unittest.TestCase):
    def setUp(self):
        fake17.Fake17.registered.clear()

    def test_check_reports_quota(self):
        self.assertEqual(ask(action="check"), (200, {"remaining": 198, "total": 200}))

    def test_wrong_and_missing_key(self):
        self.assertEqual(ask(key="wrong-key-000", action="check")[1]["error"]["code"], "bad_key")
        self.assertEqual(ask(key="", action="check")[1]["error"]["code"], "no_key")

    def test_fetch_moving_parcel(self):
        parcel = one(action="fetch", items=[{"number": "FAKE0000001"}])
        self.assertEqual(parcel["status"], "InTransit")
        self.assertEqual(parcel["sender"], {"country": "CN", "state": "Guangdong", "city": "Shenzhen"})
        self.assertEqual(parcel["carrier"]["name"], "DHL Express")
        self.assertEqual([e["location"][:4] for e in parcel["events"]], ["LEIP", "HONG", "SHEN"])

    def test_events_from_two_carriers_are_merged_newest_first(self):
        item = fake17.record("X", "InTransit", None, None, [fake17.event("2026-12-01T10:00:00+00:00", "first", "A")])
        item["track_info"]["tracking"]["providers"].append(
            {"provider": {"key": 1}, "events": [fake17.event("2026-12-03T10:00:00+00:00", "second", "B")]})
        self.assertEqual([e["text"] for e in track.clean_parcel(item)["events"]], ["second", "first"])

    def test_coordinates_become_numbers(self):
        item = fake17.record("X", "InTransit", fake17.address("GR", None, "Athens", "37.98", "23.73"), None, [])
        self.assertEqual(track.clean_parcel(item)["sender"]["lat"], 37.98)

    def test_add_known_number_costs_nothing(self):
        self.assertEqual(one(action="add", items=[{"number": "FAKE0000001"}])["state"], "ok")
        self.assertEqual(fake17.Fake17.registered, {})

    def test_add_new_number_registers_then_fills_in(self):
        self.assertEqual(one(action="add", items=[{"number": "NEW12345"}])["state"], "pending")
        self.assertEqual(one(action="fetch", items=[{"number": "NEW12345"}])["state"], "pending")
        self.assertEqual(one(action="fetch", items=[{"number": "NEW12345"}])["state"], "ok")

    def test_unknown_carrier_can_be_chosen(self):
        self.assertEqual(one(action="add", items=[{"number": "NOCARRIER1"}])["state"], "carrier_unknown")
        self.assertEqual(one(action="add", items=[{"number": "NOCARRIER1", "carrier": 7071}])["state"], "pending")

    def test_list(self):
        self.assertEqual([i["number"] for i in ask(action="list")[1]["items"]], ["FAKE0000001", "FAKE0000002"])

    def test_bad_input(self):
        for body in ({"action": "fetch", "items": []}, {"action": "fetch", "items": [{"number": "a b"}]},
                     {"action": "fetch", "items": ["x"]}, {"action": "nope"}, {"action": "list", "page": "2"}):
            self.assertEqual(ask(**body)[0], 400, body)
        self.assertEqual(track.handle(b"not json", fake17.TEST_KEY)[0], 400)

    def test_unreachable_upstream(self):
        previous, track.UPSTREAM = track.UPSTREAM, "http://127.0.0.1:9"
        try:
            self.assertEqual(ask(action="check")[0], 502)
        finally:
            track.UPSTREAM = previous


if __name__ == "__main__":
    unittest.main()
