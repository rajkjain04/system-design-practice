// Same-origin calls to the backend. Every function resolves (never throws) to
//   { ok, status, data }
// where status is 0 when the server could not be reached and data is the parsed JSON body or null.

const TIMEOUT_MS = 15000;
// Browsers refuse a keepalive request whose body is larger than 64 KB.
const KEEPALIVE_MAX_BYTES = 60000;

async function request(method, path, body, options) {
  const init = { method: method, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  // keepalive lets a request outlive the page: an answer that is on its way to the server still
  // arrives when the app is closed or swiped away. A body too big for it is sent the normal way.
  if (options && options.keepalive && new TextEncoder().encode(init.body).length <= KEEPALIVE_MAX_BYTES) {
    init.keepalive = true;
  }

  let timer = null;
  if (typeof AbortController === 'function') {
    const controller = new AbortController();
    init.signal = controller.signal;
    timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  }

  try {
    const response = await fetch(path, init);
    let data = null;
    try {
      data = await response.json();
    } catch (error) {
      data = null; // not JSON (for example an HTML error page)
    }
    return { ok: response.ok, status: response.status, data: data };
  } catch (error) {
    return { ok: false, status: 0, data: null };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export const api = {
  getSession() {
    return request('GET', '/api/session');
  },
  login(passcode) {
    return request('POST', '/api/login', { passcode: passcode });
  },
  logout() {
    return request('POST', '/api/logout', {});
  },
  getProgress(timeZone) {
    return request('GET', '/api/progress?tz=' + encodeURIComponent(timeZone || 'UTC'));
  },
  /** Always sent with keepalive: the answer just given is the one most likely to be in flight when the learner leaves. */
  postAttempts(attempts) {
    return request('POST', '/api/attempts', { attempts: attempts }, { keepalive: true });
  },
  reset(scope) {
    return request('POST', '/api/reset', scope);
  },
};
