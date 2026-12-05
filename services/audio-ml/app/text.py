"""Transcript normalization and phrase matching for consent verification."""

from __future__ import annotations

import re
import unicodedata

_NUMBERS = {
    "0": "zero", "1": "one", "2": "two", "3": "three", "4": "four",
    "5": "five", "6": "six", "7": "seven", "8": "eight", "9": "nine", "10": "ten",
}
_CONTRACTIONS = {
    "i'm": "i am", "im": "i am", "i've": "i have", "it's": "it is",
    "don't": "do not", "can't": "cannot", "won't": "will not",
}


def normalize(text: str) -> list[str]:
    """Lowercase, strip accents and punctuation, expand contractions and small digits."""
    text = unicodedata.normalize("NFKD", text)
    text = "".join(character for character in text if not unicodedata.combining(character))
    text = text.lower().replace("’", "'")
    words: list[str] = []
    for token in re.findall(r"[a-z0-9']+", text):
        token = _CONTRACTIONS.get(token, token).replace("'", "")
        words.extend(_NUMBERS.get(part, part) for part in token.split())
    return [word for word in words if word]


def word_error_rate(reference: list[str], hypothesis: list[str]) -> float:
    """Levenshtein distance over words divided by reference length."""
    if not reference:
        return 0.0 if not hypothesis else 1.0
    previous = list(range(len(hypothesis) + 1))
    for row, expected in enumerate(reference, start=1):
        current = [row] + [0] * len(hypothesis)
        for column, heard in enumerate(hypothesis, start=1):
            current[column] = min(
                previous[column] + 1,
                current[column - 1] + 1,
                previous[column - 1] + (expected != heard),
            )
        previous = current
    return previous[-1] / len(reference)


def phrase_match_score(expected_phrase: str, transcript: str) -> float:
    """1 - WER against the expected phrase, clipped to [0, 1]."""
    return max(0.0, 1.0 - word_error_rate(normalize(expected_phrase), normalize(transcript)))
