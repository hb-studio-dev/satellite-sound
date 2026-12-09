"""Offline regression tests: no actual CelesTrak requests."""
import errno
import http.client
import json
import os
from pathlib import Path
import socket
import ssl
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError

import update_satellites as updater


class OrbitalUpdateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.target = root / 'satellites.csv'
        self.state = root / '.satellite-update.json'
        self.target.write_bytes(b'previous CSV')
        self.now = 100000.0
        self.write_state(last_attempt=self.now - 7200, paused=False)
        for p in (
            patch.multiple(updater, TARGET=self.target, STATE=self.state,
                           LOCK=root / '.satellite-update.lock'),
            patch.object(updater.time, 'time', side_effect=lambda: self.now),
            patch.dict(os.environ, {'PERSIST_UPDATE_STATE': '0'}),
        ):
            p.start()
            self.addCleanup(p.stop)

    def write_state(self, **state):
        self.state.write_text(json.dumps(state))

    def read_state(self):
        return json.loads(self.state.read_text())

    def run_update(self, *args):
        with patch('sys.argv', ['update_satellites.py', *args]):
            return updater.main()

    def valid_csv(self):
        fields = sorted(updater.REQUIRED)
        values = {'OBJECT_NAME': 'TEST', 'EPOCH': '2026-12-09T00:00:00', 'NORAD_CAT_ID': '1'}
        return (','.join(fields) + '\n' +
                ','.join(values.get(field, '1') for field in fields) + '\n').encode()

    def test_transient_errors_wait_for_next_eligible_run(self):
        for error in (TimeoutError('timed out'), URLError(TimeoutError('timed out')),
                      ConnectionResetError('reset'), socket.gaierror(socket.EAI_AGAIN, 'DNS'),
                      OSError(errno.ENETUNREACH, 'network'), http.client.IncompleteRead(b'partial')):
            with self.subTest(error=error):
                self.target.write_bytes(b'previous CSV')
                self.write_state(last_attempt=self.now - 7200, paused=False)
                with patch.object(updater, 'fetch', side_effect=error) as fetch:
                    self.assertEqual(self.run_update(), 1)
                    fetch.assert_called_once()
                self.assertFalse(self.read_state()['paused'])
                self.assertEqual(self.read_state()['last_attempt'], self.now)
                self.assertEqual(self.target.read_bytes(), b'previous CSV')
                self.now += 7199
                with patch.object(updater, 'fetch', return_value=self.valid_csv()) as fetch:
                    self.assertEqual(self.run_update(), 0)
                    self.assertEqual(self.run_update('--resume'), 0)
                    fetch.assert_not_called()
                    self.now += 1
                    self.assertEqual(self.run_update(), 0)
                    fetch.assert_called_once()
                self.assertEqual(self.target.read_bytes(), self.valid_csv())

    def test_cooldown_is_measured_from_completion_of_request(self):
        def slow_fetch():
            self.now += 45
            raise TimeoutError('timed out')

        with patch.object(updater, 'fetch', side_effect=slow_fetch):
            self.assertEqual(self.run_update(), 1)
        self.assertEqual(self.read_state()['last_attempt'], self.now)
        self.now += 7199
        with patch.object(updater, 'fetch') as fetch:
            self.assertEqual(self.run_update(), 0)
            fetch.assert_not_called()

    def test_any_non_200_http_error_requires_manual_review(self):
        for code in (301, 401, 403, 404, 408, 429, 500, 503):
            with self.subTest(code=code):
                self.write_state(last_attempt=self.now - 7200, paused=False)
                error = HTTPError(updater.URL, code, 'HTTP error', {}, None)
                with patch.object(updater, 'fetch', side_effect=error) as fetch:
                    self.assertEqual(self.run_update(), 1)
                    self.assertTrue(self.read_state()['paused'])
                    self.now += 14400
                    self.assertEqual(self.run_update(), 1)
                    fetch.assert_called_once()
                self.assertEqual(self.target.read_bytes(), b'previous CSV')

    def test_invalid_csv_and_unknown_errors_keep_previous_data(self):
        for options in ({'return_value': b'invalid CSV'},
                        {'side_effect': URLError(ssl.SSLCertVerificationError('certificate'))},
                        {'side_effect': RuntimeError('unexpected')}):
            with self.subTest(options=options):
                self.write_state(last_attempt=self.now - 7200, paused=False)
                with patch.object(updater, 'fetch', **options) as fetch:
                    self.assertEqual(self.run_update(), 1)
                    self.assertTrue(self.read_state()['paused'])
                    self.now += 14400
                    self.assertEqual(self.run_update(), 1)
                    fetch.assert_called_once()
                self.assertEqual(self.target.read_bytes(), b'previous CSV')

    def test_legacy_timeout_recovers_without_manual_resume(self):
        self.write_state(last_attempt=self.now - 7200, paused=True,
                         error='<urlopen error timed out>')
        with patch.object(updater, 'fetch', return_value=self.valid_csv()) as fetch:
            self.assertEqual(self.run_update(), 0)
            fetch.assert_called_once()
        self.assertFalse(self.read_state()['paused'])

    def test_legacy_timeout_does_not_bypass_interval(self):
        self.write_state(last_attempt=self.now - 7199, paused=True,
                         error='<urlopen error timed out>')
        with patch.object(updater, 'fetch') as fetch:
            self.assertEqual(self.run_update(), 0)
            fetch.assert_not_called()
        self.assertFalse(self.read_state()['paused'])
        self.assertEqual(self.read_state()['last_attempt'], self.now - 7199)

    def test_other_legacy_pauses_are_not_cleared(self):
        for error in ('HTTP Error 403: Forbidden', 'HTTP Error 429: Too Many Requests',
                      'Previous update interrupted or still running', 'Unexpected CSV headers'):
            self.write_state(last_attempt=self.now - 14400, paused=True, error=error)
            with patch.object(updater, 'fetch') as fetch:
                self.assertEqual(self.run_update(), 1)
                fetch.assert_not_called()
            self.assertTrue(self.read_state()['paused'])

    def test_manual_resume_respects_interval(self):
        self.write_state(last_attempt=self.now - 7199, paused=True,
                         error='HTTP Error 403: Forbidden', error_kind='manual_review')
        with patch.object(updater, 'fetch', return_value=self.valid_csv()) as fetch:
            self.assertEqual(self.run_update('--resume'), 0)
            fetch.assert_not_called()
            self.now += 1
            self.assertEqual(self.run_update(), 0)
            fetch.assert_called_once()


if __name__ == '__main__':
    unittest.main()
