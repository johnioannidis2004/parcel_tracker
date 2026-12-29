"""A stand-in for the 17TRACK API, shaped like its v2.4 documentation.

Used by the tests and by `python dev/serve.py --fake`, so the live-tracking
flow can be tried without a real key or real parcels. The only key it accepts
is TEST_KEY.

Numbers it knows:
  FAKE0000001  already registered, moving, city-level addresses
  FAKE0000002  already registered, delivered, only countries shared
  FAKE0000003  registered with one carrier, but its record lists another carrier first
  SLOW...      as FAKE0000001, with news that only an on-demand check returns
  NEW...       not registered yet; readable on the second read after registering
  NOCARRIER... carrier cannot be detected unless one is given
  anything else: registers, but never has data
"""

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TEST_KEY = "local-test-key-0001"


def address(country=None, state=None, city=None, lat=None, lng=None):
    return {
        "country": country, "state": state, "city": city, "street": None, "postal_code": None,
        "coordinates": {"longitude": lng, "latitude": lat},
    }


def event(time, text, location, place=None):
    return {
        "time_iso": time, "time_utc": None, "description": text, "description_translation": None,
        "location": location, "stage": None, "sub_status": None, "address": place or address(),
    }


def record(number, status, sender, recipient, events, carrier=(100001, "DHL Express", "https://mydhl.express.dhl/"),
           registered=None, synced="2026-12-28T02:00:00Z"):
    return {
        "number": number, "carrier": registered or carrier[0], "tag": "",
        "track_info": {
            "shipping_info": {"shipper_address": sender, "recipient_address": recipient},
            "latest_status": {"status": status, "sub_status": f"{status}_Other", "sub_status_descr": None},
            "latest_event": events[0] if events else None,
            "time_metrics": {"estimated_delivery_date": {
                "source": "Official", "from": "2026-12-30T00:00:00+01:00", "to": "2026-12-31T00:00:00+01:00"}},
            "tracking": {"providers": [{
                "provider": {"key": carrier[0], "name": carrier[1], "homepage": carrier[2], "country": "DE"},
                "latest_sync_status": "Success", "latest_sync_time": synced,
                "events": events,
            }]},
        },
    }


KNOWN = {
    "FAKE0000001": record(
        "FAKE0000001", "InTransit",
        address("CN", "Guangdong", "Shenzhen"), address("FR", None, "Lyon"),
        [
            event("2026-12-27T21:10:00+01:00", "Processed at sort facility", "LEIPZIG - GERMANY"),
            event("2026-12-26T08:00:00+08:00", "Departed facility", "HONG KONG - HONG KONG SAR, CHINA"),
            event("2026-12-25T17:30:00+08:00", "Shipment picked up", "SHENZHEN - CHINA, PEOPLES REPUBLIC"),
        ]),
    "FAKE0000002": record(
        "FAKE0000002", "Delivered",
        address("US"), address("GB"),
        [
            event("2026-12-20T11:02:00+00:00", "Delivered", "", address("GB")),
            event("2026-12-18T04:40:00-08:00", "Departed", "LOS ANGELES, CA", address("US", "CA", "Los Angeles")),
        ], (21051, "USPS", "https://www.usps.com/")),
    "FAKE0000003": record(
        "FAKE0000003", "InTransit",
        address("CN", "Guangdong", "Shenzhen"), address("GR", None, "Athens"),
        [event("2026-12-28T09:00:00+02:00", "Arrived in destination country", "ATHENS, GREECE")],
        (10021, "Hellenic Post", "https://www.elta.gr/"), registered=3011),
}
KNOWN["SLOW0000001"] = {**KNOWN["FAKE0000001"], "number": "SLOW0000001"}

NEWS = event("2026-12-29T06:15:00+01:00", "Out for delivery", "LYON, FRANCE")


class Fake17(BaseHTTPRequestHandler):
    registered = {}  # number -> how many times it was read since registering
    on_demand = 0  # quota used by on-demand checks

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"null")
        if self.headers.get("17token") != TEST_KEY:
            return self.answer({"code": -18010002, "data": {}}, 401)
        name = self.path.rsplit("/", 1)[-1]
        self.answer(getattr(self, name)(body))

    def getquota(self, _):
        used = 2 + len(self.registered) + self.on_demand
        return {"code": 0, "data": {"quota_total": 200, "quota_used": used, "quota_remain": 200 - used}}

    def gettrackinfo(self, items):
        accepted, rejected = [], []
        for item in items:
            number = item["number"]
            if number in KNOWN and item.get("carrier") not in (None, KNOWN[number]["carrier"]):
                # A record is found by number and registered carrier together.
                rejected.append({"number": number, "error": {"code": -18019902, "message": "not registered"}})
            elif number in KNOWN:
                accepted.append(KNOWN[number])
            elif number in self.registered:
                self.registered[number] += 1
                if number.startswith("NEW") and self.registered[number] >= 2:
                    accepted.append({**KNOWN["FAKE0000001"], "number": number})
                else:
                    rejected.append({"number": number, "error": {"code": -18019909, "message": "No tracking info at the moment."}})
            else:
                rejected.append({"number": number, "error": {"code": -18019902, "message": "not registered"}})
        return {"code": 0, "data": {"accepted": accepted, "rejected": rejected}}

    def getRealTimeTrackInfo(self, items):
        item, = items  # 17TRACK takes exactly one
        number = item["number"]
        if item.get("carrier") == 21051:
            return {"code": 0, "data": {"accepted": [], "rejected": [
                {"number": number, "error": {"code": -18019818, "message": "The carrier is not supported."}}]}}
        Fake17.on_demand += 1
        known = KNOWN.get(number, KNOWN["FAKE0000001"])
        events = known["track_info"]["tracking"]["providers"][0]["events"]
        fresh = record(number, "OutForDelivery", address("CN", "Guangdong", "Shenzhen"), address("FR", None, "Lyon"),
                       [NEWS, *events], synced="2026-12-29T08:00:00Z")
        return {"code": 0, "data": {"accepted": [fresh if number.startswith("SLOW") else known], "rejected": []}}

    def register(self, items):
        accepted, rejected = [], []
        for item in items:
            if item["number"].startswith("NOCARRIER") and not item.get("carrier"):
                rejected.append({"number": item["number"], "error": {"code": -18019903, "message": "The carrier cannot be detected."}})
            else:
                self.registered[item["number"]] = 0
                accepted.append({"origin": 1, "number": item["number"], "carrier": item.get("carrier") or 3011})
        return {"code": 0, "data": {"accepted": accepted, "rejected": rejected}}

    def gettracklist(self, _):
        numbers = list(KNOWN) + list(self.registered)
        return {
            "page": {"data_total": len(numbers), "page_total": 1, "page_no": 1, "page_size": 40},
            "code": 0,
            "data": {"accepted": [{"number": number, "carrier": 100001, "tag": ""} for number in numbers]},
        }

    def answer(self, body, status=200):
        payload = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_):
        pass


def start(port=0):
    """Run in a background thread; returns the server (its port is server_address[1])."""
    import threading
    server = ThreadingHTTPServer(("127.0.0.1", port), Fake17)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server
