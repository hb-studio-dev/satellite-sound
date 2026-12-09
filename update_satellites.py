#!/usr/bin/env python3
"""Run from CLI/cron only. Publish a validated shared CSV atomically."""
import argparse
import csv
import errno
import fcntl
import gzip
import http.client
import io
import json
import math
import os
from pathlib import Path
import sys
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT
TARGET = PUBLIC / 'satellites.csv'
STATE = ROOT / '.satellite-update.json'
LOCK = ROOT / '.satellite-update.lock'
URL = 'https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=csv'
MIN_INTERVAL = 7200
MAX_BYTES = 32 * 1024 * 1024
REQUIRED = set('OBJECT_NAME EPOCH NORAD_CAT_ID MEAN_MOTION ECCENTRICITY INCLINATION RA_OF_ASC_NODE ARG_OF_PERICENTER MEAN_ANOMALY BSTAR MEAN_MOTION_DOT MEAN_MOTION_DDOT'.split())

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

def atomic_write(path, data, mode=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=path.parent, prefix='.'+path.name+'.')
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(name, mode)
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)

def save_state(state):
    atomic_write(STATE, json.dumps(state).encode(), 0o600)

def validate(data):
    if len(data) > MAX_BYTES:
        raise ValueError('CSV too large')
    reader = csv.DictReader(io.StringIO(data.decode('utf-8-sig')), strict=True)
    if not REQUIRED.issubset(reader.fieldnames or []):
        raise ValueError('Unexpected CSV headers')
    count = 0
    for row in reader:
        if None in row or any(not row.get(k) for k in REQUIRED):
            raise ValueError('Invalid or incomplete CSV row')
        if int(row['NORAD_CAT_ID']) <= 0:
            raise ValueError('Invalid satellite ID')
        for k in REQUIRED - {'OBJECT_NAME','EPOCH','NORAD_CAT_ID'}:
            if not math.isfinite(float(row[k])):
                raise ValueError('Non-finite orbital value')
        if float(row['MEAN_MOTION']) <= 0:
            raise ValueError('Invalid mean motion')
        count += 1
    if not count:
        raise ValueError('Empty CSV')
    return count

def fetch():
    req = urllib.request.Request(URL, headers={'User-Agent':'SatelliteRadar/1.0 (shared orbital cache)', 'Accept-Encoding':'gzip', 'Accept':'text/csv'})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=45) as response:
        if response.status != 200:
            raise RuntimeError('HTTP '+str(response.status))
        data = response.read(MAX_BYTES+1)
        if len(data)>MAX_BYTES:
            raise ValueError('Response too large')
        if response.headers.get('Content-Encoding','').lower() == 'gzip':
            with gzip.GzipFile(fileobj=io.BytesIO(data)) as f:
                data = f.read(MAX_BYTES+1)
        return data

# Only positively identified transport failures are eligible for automatic retry.
# CelesTrak requests a human investigation after ANY non-200 HTTP response,
# including redirects and server errors. Do not treat those as transient.
def is_transient_network_error(error):
    if isinstance(error, urllib.error.HTTPError):
        return False
    if isinstance(error, urllib.error.URLError):
        return is_transient_network_error(error.reason)
    if isinstance(error, (TimeoutError, ConnectionError,
                          http.client.IncompleteRead, http.client.RemoteDisconnected)):
        return True
    if isinstance(error, socket.gaierror):
        return error.errno == socket.EAI_AGAIN
    return isinstance(error, OSError) and error.errno in {
        errno.ETIMEDOUT, errno.ENETUNREACH, errno.EHOSTUNREACH,
        errno.ENETDOWN, errno.EHOSTDOWN,
    }


def legacy_timeout_pause(state):
    # Old versions paused even for timeouts and recorded only a message.
    # Recover the known timeout state without clearing other safety pauses.
    return (
        state.get('paused') and 'error_kind' not in state
        and state.get('error') in ('<urlopen error timed out>', 'timed out')
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--resume',action='store_true',help='Resume after investigating an error; still respects the two-hour interval')
    parser.add_argument('--import-csv',type=Path,help='Publish a previously acquired CSV without contacting CelesTrak')
    args=parser.parse_args()
    with LOCK.open('a') as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            print('Another update is running. Skipped.')
            return 0
        state=json.loads(STATE.read_text()) if STATE.exists() else {}
        if args.import_csv:
            data=args.import_csv.read_bytes()
            count=validate(data)
            atomic_write(TARGET,data)
            # Conservative: prevent a network fetch for two hours after import.
            state['last_attempt']=time.time()
            save_state(state)
            print(f'Imported {count} satellites. No network request.')
            return 0
        if legacy_timeout_pause(state):
            state['paused'] = False
            state['error_kind'] = 'transient_network'
            save_state(state)
            print('Previous timeout is eligible for a scheduled retry.')
        if state.get('paused') and not args.resume:
            print('Updates paused after error; investigate, then use --resume. '+str(state.get('error','')),file=sys.stderr)
            return 1
        if args.resume:
            state['paused']=False
            state.pop('error',None)
            state.pop('error_kind',None)
            save_state(state)
        now=time.time()
        last=float(state.get('last_attempt', TARGET.stat().st_mtime if TARGET.exists() else 0))
        if now-last<MIN_INTERVAL:
            print('Shared file retained. Next upstream request is not due.')
            return 0
        # Persist before attempting, so an interrupted job cannot retry immediately.
        save_state({'last_attempt':now,'paused':True,'error':'Previous update interrupted or still running'})
        # On Actions, preserve the attempt before any upstream HTTP request.
        if os.environ.get('PERSIST_UPDATE_STATE') == '1':
            subprocess.run(['git','add','--',STATE.name],cwd=ROOT,check=True)
            subprocess.run(['git','commit','-m','Record orbital data update attempt'],cwd=ROOT,check=True)
            subprocess.run(['git','push','origin','HEAD:main'],cwd=ROOT,check=True)
        fetch_completed = False
        try:
            data=fetch()
            fetch_completed = True
            count=validate(data)
            atomic_write(TARGET,data)
            save_state({'last_attempt': max(now, time.time()), 'paused': False})
            print(f'Published {count} satellites to {TARGET}')
            return 0
        except Exception as e:
            transient = not fetch_completed and is_transient_network_error(e)
            save_state({
                'last_attempt': max(now, time.time()),
                'paused': not transient,
                'error': str(e),
                'error_kind': 'transient_network' if transient else 'manual_review',
            })
            if transient:
                print(f'Temporary network failure: {e}. Existing CSV retained. '
                      'Retry at the next eligible scheduled run (minimum two hours).',
                      file=sys.stderr)
            else:
                print(f'Update stopped: {e}. Existing CSV unchanged if download/validation failed. '
                      'Investigate before --resume.', file=sys.stderr)
            return 1

if __name__=='__main__':
    sys.exit(main())
