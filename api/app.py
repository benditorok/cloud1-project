import os
import re
import socket
from pathlib import Path

import psycopg
from flask import Flask, jsonify, request
from psycopg.rows import dict_row
from werkzeug.exceptions import HTTPException

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 1024
replica = socket.gethostname()
statuses = ("quiet", "some-seats", "full")
spot_id_pattern = re.compile(r"[a-z0-9-]{1,32}")
history_page_size = 25


def connect():
    password = Path(os.getenv("DB_PASSWORD_FILE", "/run/secrets/db_app_password"))
    return psycopg.connect(
        host=os.getenv("DB_HOST", "postgres"),
        port=os.getenv("DB_PORT", "5432"),
        dbname="campus_pulse",
        user="campus_app",
        password=password.read_text().strip(),
        connect_timeout=2,
        options="-c statement_timeout=2500 -c timezone=UTC",
        row_factory=dict_row,
    )


def serialize_report(row):
    if row["reported_at"] is not None:
        row["reported_at"] = row["reported_at"].isoformat()
    return row


@app.after_request
def prevent_caching(response):
    response.headers["Cache-Control"] = "no-store"
    return response


@app.errorhandler(HTTPException)
def http_error(error):
    response = error.get_response()
    response.data = app.json.dumps({"error": error.name})
    response.content_type = "application/json"
    return response


@app.errorhandler(psycopg.Error)
def database_error(error):
    app.logger.warning("Database request failed (%s)", type(error).__name__)
    return jsonify(error="The study-spot database is temporarily unavailable."), 503


@app.get("/healthz")
def health():
    return "ok\n"


@app.get("/api/spots")
def list_spots():
    with connect() as db:
        spots = db.execute("""
            SELECT s.id, s.name, s.location, latest.id::text AS report_id,
                latest.status, latest.reported_at
            FROM spots AS s
            LEFT JOIN LATERAL (
                SELECT id, status, reported_at FROM reports
                WHERE spot_id = s.id
                ORDER BY reported_at DESC, id DESC
                LIMIT 1
            ) AS latest ON true
            ORDER BY s.position
        """).fetchall()

    return jsonify(spots=[serialize_report(spot) for spot in spots], replica=replica)


@app.get("/api/spots/<spot_id>/history")
def spot_history(spot_id):
    before = request.args.get("before")
    if before is not None and (
        not re.fullmatch(r"[1-9][0-9]{0,18}", before) or int(before) > 2**63 - 1
    ):
        return jsonify(error="The history cursor is invalid."), 400
    if not spot_id_pattern.fullmatch(spot_id):
        return jsonify(error="That study spot does not exist."), 404

    with connect() as db:
        if db.execute("SELECT 1 FROM spots WHERE id = %s", (spot_id,)).fetchone() is None:
            return jsonify(error="That study spot does not exist."), 404

        rows = db.execute("""
            SELECT r.id::text AS id, r.status, r.reported_at
            FROM reports AS r
            WHERE r.spot_id = %(spot_id)s
                AND r.reported_at >= statement_timestamp() - interval '24 hours'
                AND (
                    %(before)s::bigint IS NULL OR (r.reported_at, r.id) < (
                        SELECT reported_at, id FROM reports
                        WHERE id = %(before)s AND spot_id = %(spot_id)s
                    )
                )
            ORDER BY r.reported_at DESC, r.id DESC
            LIMIT %(limit)s
        """, {
            "spot_id": spot_id,
            "before": int(before) if before is not None else None,
            "limit": history_page_size + 1,
        }).fetchall()

    reports = rows[:history_page_size]
    next_before = reports[-1]["id"] if len(rows) > history_page_size else None
    return jsonify(reports=[serialize_report(report) for report in reports], next_before=next_before)


@app.post("/api/reports")
def submit_report():
    report = request.get_json()
    if not isinstance(report, dict):
        return jsonify(error="Choose a study spot and an occupancy level."), 400

    spot_id = report.get("spot_id")
    status = report.get("status")
    if not isinstance(spot_id, str) or not spot_id_pattern.fullmatch(spot_id):
        return jsonify(error="Choose a study spot."), 400
    if status not in statuses:
        return jsonify(error="Choose an occupancy level."), 400

    with connect() as db:
        saved = db.execute("""
            INSERT INTO reports (spot_id, status)
            SELECT id, %s FROM spots WHERE id = %s
            RETURNING id::text AS id, spot_id, status, reported_at
        """, (status, spot_id)).fetchone()

    if saved is None:
        return jsonify(error="That study spot does not exist."), 404

    return jsonify(report=serialize_report(saved), replica=replica)
