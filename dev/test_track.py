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
        fake17.Fake17.on_demand = 0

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

    def test_record_is_read_again_with_the_carrier_it_returned(self):
        first = one(action="fetch", items=[{"number": "FAKE0000003"}])
        again = one(action="fetch", items=[{"number": "FAKE0000003", "carrier": first["carrier"]["key"]}])
        self.assertEqual((first["state"], again["state"]), ("ok", "ok"))
        self.assertEqual(again["carrier"]["name"], "Hellenic Post")

    def test_fetch_recovers_from_a_wrong_saved_carrier(self):
        parcel = one(action="fetch", items=[{"number": "FAKE0000003", "carrier": 10021}])
        self.assertEqual((parcel["state"], parcel["carrier"]["key"]), ("ok", 3011))

    def test_choosing_another_carrier_still_registers_it(self):
        self.assertEqual(one(action="add", items=[{"number": "FAKE0000003", "carrier": 10021}])["state"], "pending")

    def test_newest_of_two_records_for_one_number_wins(self):
        old, new = (fake17.record("X", "InTransit", None, None, [fake17.event(f"2026-12-0{day}T10:00:00+00:00", text, "A")])
                    for day, text in ((1, "old"), (3, "new")))
        for pair in ([old, new], [new, old]):
            self.assertEqual(track.newest_by_number(pair)["X"]["events"][0]["text"], "new")

    def test_fetch_says_when_the_carrier_was_last_asked(self):
        parcel = one(action="fetch", items=[{"number": "SLOW0000001"}])
        self.assertEqual(parcel["synced"], {"time": "2026-12-28T02:00:00Z", "ok": True})

    def test_on_demand_check_returns_news_and_uses_quota(self):
        parcel = one(action="now", items=[{"number": "SLOW0000001", "carrier": 100001}])
        self.assertEqual((parcel["status"], parcel["events"][0]["text"]), ("OutForDelivery", "Out for delivery"))
        self.assertEqual(ask(action="check")[1]["remaining"], 197)

    def test_only_an_on_demand_check_uses_quota(self):
        one(action="fetch", items=[{"number": "SLOW0000001"}])
        self.assertEqual(ask(action="check")[1]["remaining"], 198)

    def test_on_demand_check_explains_an_unsupported_carrier(self):
        parcel = one(action="now", items=[{"number": "FAKE0000002", "carrier": 21051}])
        self.assertEqual(parcel["state"], "not_on_demand")

    def test_on_demand_check_takes_one_number(self):
        self.assertEqual(ask(action="now", items=[{"number": "SLOW0000001"}, {"number": "FAKE0000001"}])[0], 400)

    def test_list(self):
        self.assertEqual([i["number"] for i in ask(action="list")[1]["items"]], list(fake17.KNOWN))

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
