FROM ghcr.io/astral-sh/uv:0.13.13 AS uv
FROM python:3.13.18-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 UV_PYTHON_DOWNLOADS=never
WORKDIR /app

COPY pyproject.toml uv.lock ./
RUN --mount=from=uv,source=/uv,target=/usr/local/bin/uv uv sync --locked --no-dev --no-cache
COPY app.py ./

USER 10001:10001
EXPOSE 8000
CMD ["/app/.venv/bin/gunicorn", "--bind=0.0.0.0:8000", "--threads=4", "--timeout=15", "--no-control-socket", "app:app"]
