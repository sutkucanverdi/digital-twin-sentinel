"""Encrypted camera recordings at rest on the NAS (envelope encryption).

Every motion clip gets its own random 256-bit data key. The clip is sealed with
AES-256-GCM under that key, with the clip's metadata (camera, start, end) as
associated data, so a clip cannot be moved to another camera or time without
the tag check failing. The data key is then wrapped with the NAS master key
(also AES-256-GCM) and only the wrapped key is stored next to the clip. Nothing
is kept in plain text: losing the disk does not leak footage, and rotating the
master key only means re-wrapping the small data keys.

The simulation has no real video, so a clip's payload is a small synthetic
stand-in; its reported size is estimated from the camera's bit rate.
"""
from __future__ import annotations

import hashlib
import json
import os
from collections import deque
from dataclasses import dataclass

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

CIPHER = "AES-256-GCM, per-clip data key wrapped by the NAS master key"
CLIP_BITRATE_BPS = 2_000_000  # 1080p H.264 stream, for the size estimate
MAX_CLIPS = 500               # clips kept in the simulated vault (oldest roll off)


@dataclass(frozen=True)
class SealedClip:
    camera: str
    start: float
    end: float
    est_bytes: int
    nonce: bytes
    ciphertext: bytes
    key_nonce: bytes
    wrapped_key: bytes

    def aad(self) -> bytes:
        return json.dumps({"camera": self.camera, "start": round(self.start, 3), "end": round(self.end, 3)},
                          sort_keys=True, separators=(",", ":")).encode()


class RecordingVault:
    def __init__(self, master_key: bytes | None = None):
        self._kek = master_key or AESGCM.generate_key(bit_length=256)
        if len(self._kek) != 32:
            raise ValueError("the NAS master key must be 256 bits")
        self.key_id = hashlib.sha256(self._kek).hexdigest()[:12]
        self.clips: deque[SealedClip] = deque(maxlen=MAX_CLIPS)
        self.total_clips = 0
        self.total_bytes = 0

    @classmethod
    def from_hex(cls, key_hex: str | None) -> "RecordingVault":
        return cls(bytes.fromhex(key_hex) if key_hex else None)

    def store(self, camera: str, start: float, end: float, payload: bytes) -> SealedClip:
        dek = AESGCM.generate_key(bit_length=256)
        meta = SealedClip(camera, start, end, 0, b"", b"", b"", b"")
        nonce, key_nonce = os.urandom(12), os.urandom(12)
        clip = SealedClip(
            camera=camera, start=start, end=end,
            est_bytes=int(max(0.0, end - start) * CLIP_BITRATE_BPS / 8),
            nonce=nonce,
            ciphertext=AESGCM(dek).encrypt(nonce, payload, meta.aad()),
            key_nonce=key_nonce,
            wrapped_key=AESGCM(self._kek).encrypt(key_nonce, dek, camera.encode()),
        )
        self.clips.append(clip)
        self.total_clips += 1
        self.total_bytes += clip.est_bytes
        return clip

    def open(self, clip: SealedClip) -> bytes:
        """Decrypt a clip; raises ``cryptography.exceptions.InvalidTag`` if anything was altered."""
        dek = AESGCM(self._kek).decrypt(clip.key_nonce, clip.wrapped_key, clip.camera.encode())
        return AESGCM(dek).decrypt(clip.nonce, clip.ciphertext, clip.aad())

    def summary(self) -> dict:
        last = self.clips[-1] if self.clips else None
        return {
            "encrypted": True,
            "cipher": CIPHER,
            "key_id": self.key_id,
            "clips_stored": self.total_clips,
            "clips_plaintext": 0,
            "recorded_gb": round(self.total_bytes / 1e9, 3),
            "last_clip": f"{last.camera} · {int(last.end - last.start)} s" if last else "none yet",
        }
