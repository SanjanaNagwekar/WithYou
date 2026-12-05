"""16-bit watermark payload: a 4-bit WithYou scheme tag plus 12 per-keepsake bits."""

from __future__ import annotations

PAYLOAD_BITS = 16
WITHYOU_TAG = 0b1011
TAG_SHIFT = 12


def to_bits(payload: int) -> list[int]:
    if not 0 <= payload < 1 << PAYLOAD_BITS:
        raise ValueError("payload_out_of_range")
    return [(payload >> (PAYLOAD_BITS - 1 - index)) & 1 for index in range(PAYLOAD_BITS)]


def from_bits(bits: list[int]) -> int:
    value = 0
    for bit in bits:
        value = (value << 1) | (1 if bit else 0)
    return value


def has_withyou_tag(payload: int) -> bool:
    return payload >> TAG_SHIFT == WITHYOU_TAG
