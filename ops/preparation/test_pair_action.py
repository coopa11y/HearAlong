"""Decision coverage independent of media paths and worker side effects."""
import unittest

from preparation_plan import pair_action


class PairActionTest(unittest.TestCase):
    def test_pair_actions(self):
        defaults = dict(controller=False, ready=False, review=False, stale_review=False, preserved=False,
                        changed=False, requested=False, auto_due=False, can_prepare=True)
        for expected, changes in [
            ("prepare", {}), ("observe", dict(ready=True)), ("observe", dict(review=True)),
            ("observe", dict(preserved=True, changed=True)), ("force", dict(ready=True, requested=True)),
            ("force", dict(review=True, auto_due=True)), ("force", dict(review=True, changed=True)),
            ("queued", dict(ready=True, requested=True, can_prepare=False)),
            ("queued", dict(controller=True)), ("queued", dict(controller=True, review=True, stale_review=True)),
            ("observe", dict(controller=True, review=True, requested=True)),
        ]:
            with self.subTest(**changes):
                self.assertEqual(pair_action(**(defaults | changes)), expected)
