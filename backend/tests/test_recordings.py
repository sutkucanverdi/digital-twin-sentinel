"""Camera recordings are encrypted at rest on the NAS (envelope encryption)."""
import dataclasses

import pytest
from cryptography.exceptions import InvalidTag

from app.bus import InMemoryBus
from app.physical import PhysicalHouse
from app.recordings import RecordingVault
from app.house_node import SIM_START


def test_clip_round_trip_and_nothing_in_plain_text():
    vault = RecordingVault()
    payload = b"FRAME-DATA front door 07:42 " * 20
    clip = vault.store("cam_door", 1000.0, 1060.0, payload)
    assert vault.open(clip) == payload
    assert b"FRAME-DATA" not in clip.ciphertext and b"FRAME-DATA" not in clip.wrapped_key
    assert clip.est_bytes == 60 * 2_000_000 // 8
    assert vault.summary()["clips_stored"] == 1 and vault.summary()["clips_plaintext"] == 0


def test_tampering_is_detected():
    vault = RecordingVault()
    clip = vault.store("cam_door", 1000.0, 1060.0, b"secret footage")
    flipped = bytes([clip.ciphertext[0] ^ 1]) + clip.ciphertext[1:]
    with pytest.raises(InvalidTag):
        vault.open(dataclasses.replace(clip, ciphertext=flipped))
    with pytest.raises(InvalidTag):  # the clip can't be relabelled as another camera...
        vault.open(dataclasses.replace(clip, camera="cam_garden"))
    with pytest.raises(InvalidTag):  # ...or another time
        vault.open(dataclasses.replace(clip, start=2000.0))


def test_wrong_master_key_cannot_open():
    clip = RecordingVault().store("cam_door", 0.0, 30.0, b"secret footage")
    with pytest.raises(InvalidTag):
        RecordingVault().open(clip)


def test_house_seals_every_clip():
    house = PhysicalHouse(InMemoryBus(), SIM_START, seed=3)
    house.advance(2 * 24 * 3600)  # two simulated days
    nas = house.devices["nas"].state
    assert nas["clips_stored"] >= 3
    assert nas["clips_plaintext"] == 0 and nas["encrypted"]
    assert all(house.vault.open(c) for c in list(house.vault.clips)[-3:])
