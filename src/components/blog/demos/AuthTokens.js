'use client';

import { useEffect, useRef, useState } from 'react';

import { build, clock, FlowDemo, Hit, percent, RecordFrame, useRecordMode } from './AuthFlows';

// Demos for "Authentication Explained: Access Tokens and Refresh Tokens". They reuse the flow
// and the logout race from Part 1, including the dev-only record mode (?record=<demo name>).

const RECORDS = 'Refresh token records';

// ---------- The quiet refresh ----------

const QUIET_REFRESH = build([
  { text: 'Alice is about to log in at 5:00 pm. Press Play, or step through it.', store: [] },
  { text: 'Alice logs in with her email and password.', msg: { from: 'browser', label: 'POST /login' } },
  {
    text: 'The server saves a record for her refresh token. That’s her membership at reception.',
    store: [{ label: 'R1 → Alice, 30 days' }],
  },
  {
    text: 'It sends back two tokens: a 15-minute access token (the wristband), and the refresh token in an HttpOnly cookie.',
    msg: { from: 'server', label: '200 A1 + cookie R1' },
    holding: 'A1 until 5:15 · R1',
  },
  { text: '5:10 pm. Alice opens her orders. The browser sends the access token.', msg: { from: 'browser', label: 'GET /orders + A1' } },
  {
    text: 'The server checks the signature and the expiry. No lookup. Here are her orders.',
    msg: { from: 'server', label: '200 Alice’s orders', tone: 'ok' },
    tone: 'ok',
  },
  {
    text: '5:16 pm. Alice clicks again, but A1 expired at 5:15.',
    msg: { from: 'browser', label: 'GET /orders + A1' },
    holding: 'A1 expired · R1',
  },
  { text: 'The server answers 401. Alice doesn’t see this: the browser code catches it.', msg: { from: 'server', label: '401 token expired', tone: 'bad' } },
  { text: 'The browser quietly takes the refresh token to the front desk.', msg: { from: 'browser', label: 'POST /auth/refresh + R1' } },
  {
    text: 'The server finds R1 in its records. It’s still valid, so the server makes a new access token.',
    store: [{ label: 'R1 → Alice, 30 days', hit: true }],
  },
  {
    text: 'A new 15-minute access token comes back.',
    msg: { from: 'server', label: '200 A2 until 5:31' },
    holding: 'A2 until 5:31 · R1',
    store: [{ label: 'R1 → Alice, 30 days' }],
  },
  { text: 'The browser sends the orders request again, this time with A2.', msg: { from: 'browser', label: 'GET /orders + A2' } },
  {
    text: 'It works. To Alice, the page just loaded.',
    msg: { from: 'server', label: '200 Alice’s orders', tone: 'ok' },
    tone: 'ok',
  },
]);

export function AuthQuietRefresh() {
  return (
    <FlowDemo
      name="auth-quiet-refresh"
      title="The quiet refresh"
      steps={QUIET_REFRESH}
      server="Shop server"
      store
      storeLabel={RECORDS}
      caption="The access token is the day wristband. The refresh token is the membership at reception."
    />
  );
}

// ---------- Rotation: a refresh token used twice ----------

const ROTATION = build([
  {
    text: 'Someone has copied Alice’s refresh token, R1. Press Play, or step through it.',
    store: [{ label: 'R1 → Alice' }],
    holding: 'R1 (a copy exists)',
  },
  { text: '5:16 pm. Alice’s browser refreshes with R1.', msg: { from: 'browser', label: 'POST /auth/refresh + R1' } },
  {
    text: 'R1 is valid. The server marks it as used and makes a new refresh token, R2.',
    store: [{ label: 'R1 → used' }, { label: 'R2 → Alice', hit: true }],
  },
  {
    text: 'Alice gets a new access token and a new refresh token. R1 is spent.',
    msg: { from: 'server', label: '200 A2 + R2', tone: 'ok' },
    holding: 'A2 · R2',
    store: [{ label: 'R1 → used' }, { label: 'R2 → Alice' }],
  },
  {
    text: '6:00 pm. The attacker tries the copied R1.',
    client: 'Attacker’s laptop',
    holding: 'R1 (copied)',
    msg: { from: 'browser', label: 'POST /auth/refresh + R1' },
  },
  {
    text: 'R1 was already used, so two people must have it. The server can’t tell which one is Alice, so it cancels the whole chain.',
    store: [
      { label: 'R1 → used', torn: true },
      { label: 'R2 → Alice', torn: true },
    ],
  },
  {
    text: 'The attacker gets a 401.',
    msg: { from: 'server', label: '401 token reused', tone: 'bad' },
    tone: 'bad',
  },
  {
    text: 'Later, Alice’s browser refreshes with R2.',
    client: 'Alice’s browser',
    holding: 'R2',
    msg: { from: 'browser', label: 'POST /auth/refresh + R2' },
  },
  { text: 'R2 was cancelled too, so Alice is asked to log in again.', msg: { from: 'server', label: '401 please log in', tone: 'bad' } },
  { text: 'She logs in with her password. The attacker doesn’t have that.', msg: { from: 'browser', label: 'POST /login' }, holding: null },
  {
    text: 'Alice gets a fresh chain. She logged in one extra time, and the attacker is locked out.',
    msg: { from: 'server', label: '200 new A + new R', tone: 'ok' },
    holding: 'new A · new R',
    store: [{ label: 'new R → Alice' }],
    tone: 'ok',
  },
]);

export function AuthRefreshRotation() {
  return (
    <FlowDemo
      name="auth-refresh-rotation"
      title="A refresh token should only work once"
      steps={ROTATION}
      server="Shop server"
      store
      storeLabel={RECORDS}
      caption="Each refresh token works once. When a used one comes back, the whole chain is cancelled."
    />
  );
}

// ---------- Logout with two tokens ----------

// Minutes after 5:00 pm. The access token lasts until 5:15. The refresh token lasts 30 days,
// far past the end of this timeline, unless Alice logs out.
const END = 40;
const ACCESS_EXPIRES = 15;
const TICK_MS = 100;
const MINUTES_PER_TICK = 0.25;
const RECORD_SCRIPT = [
  { at: 3, type: 'attempt' },
  { at: 6, type: 'logout' },
  { at: 10, type: 'attempt' },
  { at: 25, type: 'attempt' },
];

function describe(event) {
  if (!event) {
    return 'At 5:00 pm Alice logs in, and someone copies both of her tokens. Start the clock, log Alice out, then let the attacker try.';
  }
  if (event.type === 'logout') {
    return `${clock(event.at)}: Alice logs out. The server deletes her refresh token record. The access token can’t be deleted, but it expires at 5:15.`;
  }
  const when = `${clock(event.at)}: the attacker tries both copies.`;
  if (event.access && event.refresh) {
    return `${when} Both work, because Alice is still logged in. Log her out and try again.`;
  }
  if (event.access) {
    return `${when} Refresh token: 401, its record is gone. Access token: 200, it’s still valid until 5:15.`;
  }
  if (event.refresh) {
    return `${when} Access token: 401, it expired at 5:15. Refresh token: 200, it can still make new ones. Log Alice out and try again.`;
  }
  return `${when} Both fail. The refresh token was deleted at logout, and the access token expired at 5:15.`;
}

export function AuthRefreshLogout() {
  const record = useRecordMode('auth-refresh-logout');
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loggedOutAt, setLoggedOutAt] = useState(null);
  const [attempts, setAttempts] = useState([]);
  const [last, setLast] = useState(null);
  const scriptIndex = useRef(0);

  const refreshEnd = loggedOutAt ?? END;
  const at = (minutes) => percent(minutes, END);

  useEffect(() => {
    if (!playing) {
      return undefined;
    }
    const timer = setInterval(() => {
      setNow((current) => Math.min(END, current + MINUTES_PER_TICK));
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [playing]);

  useEffect(() => {
    if (now >= END) {
      setPlaying(false);
    }
  }, [now]);

  function reset() {
    setNow(0);
    setPlaying(false);
    setLoggedOutAt(null);
    setAttempts([]);
    setLast(null);
    scriptIndex.current = 0;
  }

  function logOut(time = now) {
    if (loggedOutAt !== null || time >= END) {
      return;
    }
    setLoggedOutAt(time);
    setLast({ type: 'logout', at: time });
    setPlaying(true);
  }

  function attempt(time = now) {
    const event = {
      type: 'attempt',
      at: time,
      access: time < ACCESS_EXPIRES,
      refresh: loggedOutAt === null || time < loggedOutAt,
    };
    setAttempts((current) => [...current, event]);
    setLast(event);
    setPlaying(true);
  }

  // Record mode plays a fixed script, then loops.
  useEffect(() => {
    if (!record) {
      return undefined;
    }
    if (now === 0 && !playing) {
      const timer = setTimeout(() => setPlaying(true), 800);
      return () => clearTimeout(timer);
    }
    const next = RECORD_SCRIPT[scriptIndex.current];
    if (next && now >= next.at) {
      scriptIndex.current += 1;
      if (next.type === 'logout') {
        logOut(next.at);
      } else {
        attempt(next.at);
      }
    }
    if (now >= END) {
      const timer = setTimeout(reset, 2500);
      return () => clearTimeout(timer);
    }
    return undefined;
    // logOut and attempt read the latest state on each render, so they don't need to be deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record, now, playing]);

  const bad = last?.type === 'attempt' && loggedOutAt !== null && last.access;
  const status = describe(last);
  const lastKey = last ? `${last.type}-${last.at}` : 'start';

  const board = (
    <div className="sim-board af-race" aria-hidden="true">
      <span className="sim-label af-lane-label">Alice</span>
      <span className="sim-lane">
        <span className="af-event" style={{ left: at(0) }}>
          logs in
        </span>
        {loggedOutAt !== null && (
          <span className="af-event is-out" style={{ left: at(loggedOutAt) }}>
            logs out
          </span>
        )}
      </span>

      <span className="sim-label af-lane-label">
        <i className="af-swatch is-jwt" /> Access
      </span>
      <span className="sim-lane">
        <span className="sim-bar sim-bar-cookie" style={{ left: 0, width: at(ACCESS_EXPIRES) }} />
        {attempts.map((event) => (
          <Hit key={event.at} at={event.at} inside={event.access} end={END} />
        ))}
      </span>

      <span className="sim-label af-lane-label">
        <i className="af-swatch is-db" /> Refresh
      </span>
      <span className="sim-lane">
        <span className={`sim-bar sim-bar-db${loggedOutAt !== null ? ' is-cut' : ''}`} style={{ left: 0, width: at(refreshEnd) }} />
        {attempts.map((event) => (
          <Hit key={event.at} at={event.at} inside={event.refresh} end={END} />
        ))}
      </span>

      <span className="sim-axis">
        {[0, 10, 20, 30, 40].map((m) => (
          <span key={m} style={{ left: at(m) }}>
            {clock(m).replace(' pm', '')}
          </span>
        ))}
      </span>

      {loggedOutAt !== null && <span className="af-marker is-logout" style={{ '--at': loggedOutAt / END }} />}
      <span className="af-marker is-expiry" style={{ '--at': ACCESS_EXPIRES / END }} />
      <span className="sim-now" style={{ '--now': now / END }} />
    </div>
  );

  if (record) {
    return (
      <RecordFrame title="Logout with two tokens" caption={status} captionKey={lastKey}>
        <p className="sim-clock af-reel-clock">{clock(now)}</p>
        {board}
      </RecordFrame>
    );
  }

  return (
    <figure className="sim af">
      <div className="sim-head">
        <span className="af-legend">
          <span>
            <i className="af-swatch is-in" /> attacker got in
          </span>
          <span>
            <i className="af-swatch is-out" /> attacker blocked
          </span>
        </span>
        <span className="sim-clock" aria-label={`Simulated time ${clock(now)}`}>
          {clock(now)}
        </span>
      </div>

      {board}

      <p key={lastKey} className={`sim-status af-fade-in${bad ? ' is-bad' : ''}`} aria-live="polite">
        {status}
      </p>

      <div className="sim-controls">
        <button type="button" className="btn btn-primary btn-sm" onClick={() => logOut()} disabled={loggedOutAt !== null || now >= END}>
          Log Alice out
        </button>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => attempt()}
          disabled={now >= END || attempts.some((event) => event.at === now)}
        >
          Attacker uses copied tokens
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPlaying((current) => !current)} disabled={now >= END}>
          {playing ? 'Pause clock' : 'Start clock'}
        </button>
        <button type="button" className="text-link sim-reset" onClick={reset}>
          Reset
        </button>
      </div>

      <figcaption>
        Each simulated minute takes 0.4 seconds. The access token lasts until 5:15 (the dashed line). The refresh token
        lasts 30 days, unless Alice logs out. Compare with Part 1, where the copied JWT worked for the whole hour.
      </figcaption>
    </figure>
  );
}
