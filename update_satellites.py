#!/usr/bin/env python3
"""Run from CLI/cron only. Publish a validated shared CSV atomically."""
import argparse
import csv
from datetime import datetime, timezone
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
import zlib

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT
TARGET = PUBLIC / 'satellites.csv'
STATE = ROOT / '.satellite-update.json'
LOCK = ROOT / '.satellite-update.lock'
URL = 'https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=csv'
DIRECTORY_URL = 'https://celestrak.org/NORAD/elements/jsonDir.php'
DIRECTORY_MAX_BYTES = 64 * 1024
ERROR_BODY_LIMIT = 4096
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

def fetch_url(url, accept, max_bytes):
    req = urllib.request.Request(url, headers={
        'User-Agent': 'SatelliteRadar/1.0 (shared orbital cache)',
        'Accept-Encoding': 'gzip',
        'Accept': accept,
    })
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=45) as response:
        if response.status != 200:
            raise RuntimeError('HTTP '+str(response.status))
        data = response.read(max_bytes+1)
        if len(data) > max_bytes:
            raise ValueError('Response too large')
        if response.headers.get('Content-Encoding','').lower() == 'gzip':
            with gzip.GzipFile(fileobj=io.BytesIO(data)) as f:
                data = f.read(max_bytes+1)
        if len(data) > max_bytes:
            raise ValueError('Decompressed response too large')
        return data


def fetch_source_mtime():
    """Read CelesTrak's GP directory; do not download unchanged catalogues."""
    entries = json.loads(fetch_url(DIRECTORY_URL, 'application/json', DIRECTORY_MAX_BYTES))
    if not isinstance(entries, list):
        raise ValueError('Unexpected GP directory format')
    matches = [entry for entry in entries if isinstance(entry, dict)
               and entry.get('FILE_NAME') == 'gp-data.csv']
    if len(matches) != 1 or not isinstance(matches[0].get('FILE_MTIME'), str):
        raise ValueError('Missing or ambiguous GP directory timestamp')
    return datetime.strptime(matches[0]['FILE_MTIME'], '%Y-%m-%d %H:%M:%S UTC').replace(
        tzinfo=timezone.utc).timestamp()


def fetch():
    return fetch_url(URL, 'text/csv', MAX_BYTES)


def describe_http_error(error):
    """Keep the bounded, single-line upstream diagnostic; never retry the request."""
    try:
        body = error.read(ERROR_BODY_LIMIT)
        if error.headers and error.headers.get('Content-Encoding', '').lower() == 'gzip':
            body = zlib.decompressobj(16 + zlib.MAX_WBITS).decompress(body, ERROR_BODY_LIMIT)
        detail = ' '.join(body.decode('utf-8', errors='replace').split())
        return ''.join(c for c in detail if c.isprintable())[:ERROR_BODY_LIMIT]
    except Exception:
        # Failure to read an error body must not change the manual-review policy.
        return ''
    finally:
        try:
            error.close()
        except Exception:
            pass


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
            print('Updates paused after error; investigate, then use --resume. '
                  +str(state.get('error','')),file=sys.stderr)
            if state.get('error_detail'):
                print('Last CelesTrak response: '+state['error_detail'], file=sys.stderr)
            return 1
        if args.resume:
            state['paused']=False
            state.pop('error',None)
            state.pop('error_kind',None)
            state.pop('error_detail',None)
            state.pop('error_stage',None)
            save_state(state)
        now=time.time()
        last=float(state.get('last_attempt', TARGET.stat().st_mtime if TARGET.exists() else 0))
        if now-last<MIN_INTERVAL:
            print('Shared file retained. Next upstream request is not due.')
            return 0
        # Persist before attempting, so an interrupted job cannot retry immediately.
        # Preserve the last successful source version through interruption, failure,
        # and manual resume. The timestamp is from CelesTrak, not the checkout mtime.
        history = {k: state[k] for k in ('source_mtime', 'last_success') if k in state}
        save_state(dict(history, last_attempt=now, paused=True,
                        error='Previous update interrupted or still running'))
        # On Actions, preserve the attempt before any upstream HTTP request.
        if os.environ.get('PERSIST_UPDATE_STATE') == '1':
            subprocess.run(['git','add','--',STATE.name],cwd=ROOT,check=True)
            subprocess.run(['git','commit','-m','Record orbital data update attempt'],cwd=ROOT,check=True)
            subprocess.run(['git','push','origin','HEAD:main'],cwd=ROOT,check=True)
        fetch_completed = False
        stage = 'GP directory'
        try:
            source_mtime = fetch_source_mtime()
            if source_mtime <= history.get('source_mtime', 0):
                if not TARGET.exists():
                    raise ValueError('Prior CSV missing; restore it before requesting the same data again')
                save_state(dict(history, last_attempt=max(now, time.time()), paused=False))
                print('CelesTrak GP data has not changed. Existing CSV retained; no CSV request.')
                return 0
            stage = 'active GP CSV'
            data=fetch()
            fetch_completed = True
            stage = 'CSV validation/publication'
            count=validate(data)
            atomic_write(TARGET,data)
            finished = max(now, time.time())
            save_state(dict(history, last_attempt=finished, paused=False,
                            source_mtime=source_mtime, last_success=finished))
            print(f'Published {count} satellites to {TARGET}')
            return 0
        except Exception as e:
            transient = not fetch_completed and is_transient_network_error(e)
            detail = describe_http_error(e) if isinstance(e, urllib.error.HTTPError) else ''
            failure = dict(history, last_attempt=max(now, time.time()),
                           paused=not transient, error=str(e), error_stage=stage,
                           error_kind='transient_network' if transient else 'manual_review')
            if detail:
                failure['error_detail'] = detail
            save_state(failure)
            if detail:
                print(f'CelesTrak response ({stage}): {detail}', file=sys.stderr)
            if transient:
                print(f'Temporary network failure ({stage}): {e}. Existing CSV retained. '
                      'Retry at the next eligible scheduled run (minimum two hours).',
                      file=sys.stderr)
            else:
                print(f'Update stopped ({stage}): {e}. Existing CSV unchanged if download/validation failed. '
                      'Investigate before --resume.', file=sys.stderr)
            return 1

if __name__=='__main__':
    sys.exit(main())
