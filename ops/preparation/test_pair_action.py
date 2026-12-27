"""Decision coverage independent of media paths and worker side effects."""

import unittest

from preparation_plan import pair_action


class PairActionTest(unittest.TestCase):
    def test_pair_actions(self):
        defaults = {
            "controller": False,
            "ready": False,
            "review": False,
            "stale_review": False,
            "preserved": False,
            "changed": False,
            "requested": False,
            "auto_due": False,
            "can_prepare": True,
        }
        for expected, changes in [
            ("prepare", {}),
            ("observe", {"ready": True}),
            ("observe", {"review": True}),
            ("observe", {"preserved": True, "changed": True}),
            ("force", {"ready": True, "requested": True}),
            ("force", {"review": True, "auto_due": True}),
            ("force", {"review": True, "changed": True}),
            ("queued", {"ready": True, "requested": True, "can_prepare": False}),
            ("queued", {"controller": True}),
            ("queued", {"controller": True, "review": True, "stale_review": True}),
            ("observe", {"controller": True, "review": True, "requested": True}),
        ]:
            with self.subTest(**changes):
                self.assertEqual(pair_action(**(defaults | changes)), expected)
