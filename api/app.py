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
            SELECT s.id, s.name, s.location, r.status, r.reported_at
            FROM spots AS s
            LEFT JOIN reports AS r ON r.spot_id = s.id
            ORDER BY s.position
        """).fetchall()

    for spot in spots:
        if spot["reported_at"] is not None:
            spot["reported_at"] = spot["reported_at"].isoformat()
    return jsonify(spots=spots, replica=replica)


@app.post("/api/reports")
def submit_report():
    report = request.get_json()
    if not isinstance(report, dict):
        return jsonify(error="Choose a study spot and an occupancy level."), 400

    spot_id = report.get("spot_id")
    status = report.get("status")
    if not isinstance(spot_id, str) or not re.fullmatch(r"[a-z0-9-]{1,32}", spot_id):
        return jsonify(error="Choose a study spot."), 400
    if status not in statuses:
        return jsonify(error="Choose an occupancy level."), 400

    with connect() as db:
        saved = db.execute("""
            INSERT INTO reports (spot_id, status, reported_at)
            SELECT id, %s, clock_timestamp() FROM spots WHERE id = %s
            ON CONFLICT (spot_id) DO UPDATE
                SET status = EXCLUDED.status, reported_at = clock_timestamp()
            RETURNING spot_id, status, reported_at
        """, (status, spot_id)).fetchone()

    if saved is None:
        return jsonify(error="That study spot does not exist."), 404

    saved["reported_at"] = saved["reported_at"].isoformat()
    return jsonify(report=saved, replica=replica)
