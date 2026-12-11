"""Second usability round (2026-12-11): hours of availability per weekday and per date, the month
calendar with holidays and other named days, and statistics per patient."""
from datetime import date, timedelta

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("cryptography")

from server import hebcal  # noqa: E402
from tests.test_practice import H, build, record  # noqa: E402


@pytest.fixture()
def env(tmp_path):
    return build(tmp_path)


def test_observances_known_dates():
    o = hebcal.observances(2026)
    assert o[date(2026, 12, 5)] == "חנוכה" and o[date(2026, 3, 3)] == "פורים"
    assert o[date(2026, 4, 1)] == "ערב פסח" and o[date(2026, 4, 21)] == "יום הזיכרון"
    assert date(2026, 4, 2) not in o            # a closed holiday is not listed twice


def test_week_and_date_hours_shape_series(env):
    app, _, c = env
    pm = app.state.practice
    # Sundays only in the morning, Mondays 16-20, other days closed.
    r = c.put("/api/pm/week-hours", json={"hours": {"6": [["08:00", "12:00"]], "0": [["16:00", "20:00"]]}}, headers=H)
    assert r.status_code == 200 and pm.workdays() == [0, 6]
    assert c.put("/api/pm/week-hours", json={"hours": {"6": [["12:00", "08:00"]]}}, headers=H).status_code == 422
    # A 16:00 series starting on a Sunday moves each session to the Monday (Sunday closes at 12:00).
    p = pm.plan_series("2027-01-03", "16:00", 2, 1)
    assert p["sessions"] == ["2027-01-04T16:00", "2027-01-11T16:00"]
    assert p["moved"][0]["why"] == "מחוץ לשעות הפעילות"
    # One Wednesday opened, one Monday closed for a course.
    c.put("/api/pm/day-hours", json={"day": "2027-01-06", "hours": [["16:00", "18:00"]], "label": "יום מיוחד"}, headers=H)
    c.put("/api/pm/day-hours", json={"day": "2027-01-11", "hours": [], "label": "כנס"}, headers=H)
    p = pm.plan_series("2027-01-04", "16:00", 3, 2)
    assert "2027-01-11T16:00" not in p["sessions"]
    m = c.get("/api/pm/availability", params={"month": "2027-01"}).json()
    by = {d["day"]: d for d in m["days"]}
    assert by["2027-01-06"]["open"] and by["2027-01-06"]["source"] == "date" and by["2027-01-06"]["label"] == "יום מיוחד"
    assert not by["2027-01-11"]["open"] and by["2027-01-11"]["label"] == "כנס"
    assert by["2027-01-03"]["hours"] == [["08:00", "12:00"]] and not by["2027-01-05"]["open"]
    # reset brings the weekly pattern back
    c.put("/api/pm/day-hours", json={"day": "2027-01-11", "reset": True}, headers=H)
    assert pm.availability(date(2027, 1, 11))["open"]


def test_holiday_in_month_view_and_open_on_holiday(env):
    app, _, c = env
    m = c.get("/api/pm/availability", params={"month": "2026-12"}).json()
    by = {d["day"]: d for d in m["days"]}
    assert by["2026-12-06"]["observance"] == "חנוכה" and by["2026-12-06"]["open"]   # Sunday in Hanukkah
    m = c.get("/api/pm/availability", params={"month": "2027-04"}).json()
    by = {d["day"]: d for d in m["days"]}
    assert by["2027-04-22"]["source"] == "holiday" and not by["2027-04-22"]["open"]
    c.put("/api/pm/day-hours", json={"day": "2027-04-22", "hours": [["09:00", "11:00"]]}, headers=H)
    assert app.state.practice.availability(date(2027, 4, 22))["open"]


def test_patient_stats(env):
    app, _, c = env
    rid = record(c)
    other = record(c, "אחר", "050-0000000")
    start = date.today() - timedelta(days=30)
    while start.weekday() not in (6, 0, 1, 2, 3):
        start += timedelta(days=1)
    out = c.post(f"/api/pm/records/{rid}/series", json={"start": start.isoformat(), "time": "10:00", "length": 3, "per_week": 1}, headers=H).json()
    c.put(f"/api/pm/appointments/{out['appointments'][0]}", json={"status": "done"}, headers=H)
    c.put(f"/api/pm/appointments/{out['appointments'][1]}", json={"status": "no_show"}, headers=H)
    c.post(f"/api/pm/records/{rid}/outcomes", json={"s1": 5, "wellbeing": 3}, headers=H)
    c.post(f"/api/pm/records/{rid}/outcomes", json={"s1": 2, "wellbeing": 2}, headers=H)
    one = c.get(f"/api/pm/records/{rid}/stats").json()
    assert one["visits"] == 1 and one["no_show"] == 1 and one["attendance"] == 0.5
    assert one["series"] == [{"length": 3, "done": 1}] and one["mymop"]["change_s1"] == 3
    rows = c.get("/api/pm/stats/patients").json()["patients"]
    assert {r["record_id"] for r in rows} == {rid, other}
    assert c.get("/api/pm/records/R-NOPE0000/stats").status_code == 404
