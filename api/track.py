"""Relay between the Parcel Globe page and the 17TRACK tracking API.

17TRACK does not accept calls straight from a web page, so the page posts here
and this function forwards the request. The 17TRACK key travels in the
X-Track-Key header of each request; it is never stored or logged.

POST /api/track with JSON {"action": ..., ...}:
  check                      -> how much registration quota is left
  add    {"items": [...]}    -> register numbers that are new, then read them
  fetch  {"items": [...]}    -> read numbers that are already registered
  list   {"page": 1}         -> numbers already in the 17TRACK account

An item is {"number": "...", "carrier": 100001 (optional), "tag": "..." (optional)}.
"""

import json
import os
import re
import urllib.error
import urllib.request
from datetime import datetime
from http.server import BaseHTTPRequestHandler

UPSTREAM = os.environ.get("TRACK17_BASE_URL", "https://api.17track.net/track/v2.4")
MAX_BODY = 64 * 1024
MAX_ITEMS = 40  # 17TRACK's own limit per request

NUMBER = re.compile(r"^[A-Za-z0-9-]{5,50}$")
KEY = re.compile(r"^[\x21-\x7e]{8,200}$")

NOT_REGISTERED = -18019902
ALREADY_REGISTERED = -18019901
CARRIER_UNKNOWN = -18019903
DAILY_LIMIT = -18019907
QUOTA_EMPTY = -18019908
NO_INFO_YET = -18019909


class ApiError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


BAD_KEY = ApiError(401, "bad_key", "17TRACK did not accept this key. Check that you copied all of it.")


def call(path, payload, key):
    """POST to 17TRACK and return the decoded body, or raise ApiError."""
    request = urllib.request.Request(
        f"{UPSTREAM}/{path}",
        data=json.dumps(payload).encode(),
        headers={"17token": key, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            body = json.loads(response.read())
    except urllib.error.HTTPError as error:
        if error.code == 401:
            raise BAD_KEY from None
        if error.code == 429:
            raise ApiError(429, "too_fast", "17TRACK is limiting requests. Try again in a few seconds.") from None
        raise ApiError(502, "upstream", f"17TRACK answered with an error ({error.code}).") from None
    except (urllib.error.URLError, TimeoutError, ValueError):
        raise ApiError(502, "upstream", "17TRACK could not be reached. Try again in a minute.") from None

    code = body.get("code", 0)
    if code in (-18010001, -18010002):
        raise BAD_KEY
    if code != 0:
        raise ApiError(502, "upstream", f"17TRACK answered with an error ({code}).")
    return body


def as_float(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def clean_address(address):
    address = address or {}
    coordinates = address.get("coordinates") or {}
    place = {
        "country": address.get("country"),
        "state": address.get("state"),
        "city": address.get("city"),
        "lat": as_float(coordinates.get("latitude")),
        "lng": as_float(coordinates.get("longitude")),
    }
    return {name: value for name, value in place.items() if value not in (None, "")}


def event_moment(event):
    """Sortable time. Events without a readable time sort as the oldest."""
    for field in ("time_utc", "time_iso"):
        value = event.get(field)
        if value:
            try:
                return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
            except (ValueError, OverflowError, OSError):
                continue
    return float("-inf")


def clean_event(event):
    translated = (event.get("description_translation") or {}).get("description")
    return {
        "time": event.get("time_iso") or event.get("time_utc"),
        "text": translated or event.get("description") or "",
        "location": event.get("location") or "",
        "place": clean_address(event.get("address")),
    }


def clean_parcel(item):
    """Reduce one 17TRACK record to the fields the page uses."""
    info = item.get("track_info") or {}
    shipping = info.get("shipping_info") or {}
    status = info.get("latest_status") or {}
    metrics = info.get("time_metrics") or {}
    providers = (info.get("tracking") or {}).get("providers") or []

    raw_events = [event for provider in providers for event in (provider.get("events") or [])]
    if not raw_events and info.get("latest_event"):
        raw_events = [info["latest_event"]]
    raw_events.sort(key=event_moment, reverse=True)

    carrier = (providers[0].get("provider") or {}) if providers else {}
    eta = metrics.get("estimated_delivery_date") or {}
    return {
        "number": item.get("number"),
        "state": "ok",
        "carrier": {
            "key": carrier.get("key") or item.get("carrier"),
            "name": carrier.get("name"),
            "url": carrier.get("homepage"),
        },
        "status": status.get("status") or "NotFound",
        "sender": clean_address(shipping.get("shipper_address")),
        "recipient": clean_address(shipping.get("recipient_address")),
        "eta": {"from": eta.get("from"), "to": eta.get("to")},
        "events": [clean_event(event) for event in raw_events[:60]],
    }


def clean_rejection(item):
    error = item.get("error") or {}
    code = error.get("code")
    known = {
        NO_INFO_YET: ("pending", "The carrier has not shared anything yet."),
        NOT_REGISTERED: ("unregistered", "This number is not in your 17TRACK account."),
        CARRIER_UNKNOWN: ("carrier_unknown", "17TRACK could not tell which carrier this is. Choose the carrier."),
        QUOTA_EMPTY: ("quota", "Your 17TRACK account has no registrations left."),
        DAILY_LIMIT: ("quota", "Your 17TRACK account reached its daily limit."),
    }
    state, message = known.get(code, ("error", error.get("message") or "17TRACK rejected this number."))
    return {"number": item.get("number"), "state": state, "message": message}


def read_numbers(items, key):
    """Current tracking state for registered numbers, keyed by number."""
    query = []
    for item in items:
        entry = {"number": item["number"]}
        if item.get("carrier"):
            entry["carrier"] = item["carrier"]
        query.append(entry)
    data = call("gettrackinfo", query, key).get("data") or {}

    results = {}
    for item in data.get("accepted") or []:
        results.setdefault(item.get("number"), clean_parcel(item))
    for item in data.get("rejected") or []:
        results.setdefault(item.get("number"), clean_rejection(item))
    return results


def add_numbers(items, key):
    """Read first: registering costs quota, reading a known number does not."""
    results = read_numbers(items, key)
    missing = [
        item for item in items
        if results.get(item["number"], {"state": "unregistered"})["state"] == "unregistered"
    ]
    if not missing:
        return results

    payload = []
    for item in missing:
        entry = {"number": item["number"], "auto_detection": True}
        if item.get("carrier"):
            entry["carrier"] = item["carrier"]
        if item.get("tag"):
            entry["tag"] = item["tag"]
        payload.append(entry)
    data = call("register", payload, key).get("data") or {}

    for item in data.get("accepted") or []:
        results[item.get("number")] = {
            "number": item.get("number"),
            "state": "pending",
            "message": "Registered. The carrier's data usually arrives within a few minutes.",
        }
    for item in data.get("rejected") or []:
        rejection = clean_rejection(item)
        if (item.get("error") or {}).get("code") == ALREADY_REGISTERED:
            rejection = {"number": item.get("number"), "state": "pending", "message": "Already registered."}
        results[item.get("number")] = rejection
    return results


def list_numbers(page, key):
    body = call("gettracklist", {"page_no": page, "order_by": "RegisterTimeDesc"}, key)
    accepted = (body.get("data") or {}).get("accepted") or []
    return {
        "items": [
            {"number": item.get("number"), "carrier": item.get("carrier"), "tag": item.get("tag") or ""}
            for item in accepted
        ],
        "pages": (body.get("page") or {}).get("page_total") or 1,
    }


def read_items(body):
    items = body.get("items")
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_ITEMS:
        raise ApiError(400, "bad_request", f"Send between 1 and {MAX_ITEMS} tracking numbers.")
    clean = []
    for item in items:
        number = str(item.get("number", "")).strip() if isinstance(item, dict) else ""
        if not NUMBER.match(number):
            raise ApiError(400, "bad_number", "A tracking number has 5 to 50 letters, digits or hyphens.")
        carrier = item.get("carrier")
        clean.append({
            "number": number,
            "carrier": carrier if isinstance(carrier, int) and not isinstance(carrier, bool) else None,
            "tag": str(item.get("tag") or "")[:100],
        })
    return clean


def respond(body, key):
    if not KEY.match(key):
        raise ApiError(401, "no_key", "Connect your 17TRACK key first.")
    action = body.get("action")
    if action == "check":
        data = call("getquota", {}, key).get("data") or {}
        return {"remaining": data.get("quota_remain"), "total": data.get("quota_total")}
    if action == "add":
        return {"results": list(add_numbers(read_items(body), key).values())}
    if action == "fetch":
        return {"results": list(read_numbers(read_items(body), key).values())}
    if action == "list":
        page = body.get("page", 1)
        if not isinstance(page, int) or not 1 <= page <= 1000:
            raise ApiError(400, "bad_request", "Invalid page.")
        return list_numbers(page, key)
    raise ApiError(400, "bad_request", "Unknown action.")


def handle(raw, key):
    """Return (HTTP status, JSON-ready dict) for one request body."""
    try:
        try:
            body = json.loads(raw)
        except ValueError:
            body = None
        if not isinstance(body, dict):
            raise ApiError(400, "bad_request", "Expected a JSON object.")
        return 200, respond(body, key)
    except ApiError as error:
        return error.status, {"error": {"code": error.code, "message": error.message}}


class handler(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length > MAX_BODY:
            status, result = 413, {"error": {"code": "bad_request", "message": "Request is too large."}}
        else:
            status, result = handle(self.rfile.read(length), (self.headers.get("X-Track-Key") or "").strip())
        payload = json.dumps(result).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
