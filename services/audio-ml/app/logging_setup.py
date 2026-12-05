"""Structured JSON logs. Records only IDs, routes, sizes, durations and outcome categories."""

from __future__ import annotations

import json
import logging
import sys
import time

ALLOWED_FIELDS = {"request_id", "route", "status", "duration_ms", "input_bytes", "outcome", "model"}


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry = {
            "severity": record.levelname,
            "time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(record.created)),
            "message": record.getMessage(),
        }
        fields = getattr(record, "fields", {})
        entry.update({key: value for key, value in fields.items() if key in ALLOWED_FIELDS})
        return json.dumps(entry)


def configure() -> logging.Logger:
    logger = logging.getLogger("audio_ml")
    if not logger.handlers:
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(JsonFormatter())
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
    return logger
