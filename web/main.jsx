import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Provider, useDispatch, useSelector } from "react-redux";
import { configureStore, createSlice } from "@reduxjs/toolkit";
import {
  HashRouter,
  Routes,
  Route,
  NavLink,
  Navigate,
  useParams,
  useSearchParams,
  useNavigate,
} from "react-router-dom";
import "bootstrap/dist/css/bootstrap.min.css";
import "./style.css";
import { applyEvent, applySnapshot, follow } from "./stream";
import { putOp, allOps, flush, saveSnapshot, lastSnapshot } from "./offline";
import Register from "./pages/Register.jsx";
import Editor from "./pages/Editor.jsx";
import Laboratory from "./pages/Laboratory.jsx";
import Margins from "./pages/Margins.jsx";
import Journal from "./pages/Journal.jsx";
import Compare from "./pages/Compare.jsx";
import Appeal from "./pages/Appeal.jsx";

// Published record and private session state are separate slices.
const session = createSlice({
  name: "session",
  initialState: { role: null, token: null, refresh: null },
  reducers: {
    signedIn: (_, a) => a.payload,
    signedOut: () => ({ role: null, token: null, refresh: null }),
  },
});
const empty = {
  id: null,
  charter: null,
  events: [],
  notes: [],
  edition: null,
  log: [],
  stale: null,
};
const record = createSlice({
  name: "record",
  initialState: empty,
  reducers: {
    opened: (s, a) => (s.id === a.payload ? s : { ...empty, id: a.payload }),
    loaded: (s, a) => {
      const { events, ...rest } = a.payload;
      Object.assign(s, rest);
      if (events) s.events = applySnapshot(s.events, events);
    },
    decided: (s, a) => {
      const { timeline, status } = applyEvent(s.events, a.payload);
      s.events = timeline;
      s.log.push(
        `${new Date().toISOString()} event v${a.payload.version}: ${status}`,
      );
    },
    logged: (s, a) => {
      s.log.push(`${new Date().toISOString()} ${a.payload}`);
    },
  },
});
const store = configureStore({
  reducer: { session: session.reducer, record: record.reducer },
});

async function request(url, data, token) {
  const res = await fetch("/" + url, {
    method: data ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: data && JSON.stringify(data),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok)
    throw Object.assign(
      Error([].concat(json.message ?? res.status).join(", ")),
      { status: res.status },
    );
  return json;
}
let renewal = null;
function renew(refresh) {
  renewal ??= request("refresh", { refresh }).finally(() => (renewal = null));
  return renewal;
}
async function api(url, data) {
  const { token, refresh } = store.getState().session;
  try {
    return await request(url, data, token);
  } catch (e) {
    if (e.status !== 401 || !refresh) throw e;
    try {
      store.dispatch(session.actions.signedIn(await renew(refresh)));
    } catch {
      store.dispatch(session.actions.signedOut());
      throw e;
    }
    return request(url, data, store.getState().session.token);
  }
}
function useOnline() {
  const [online, set] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => set(true),
      off = () => set(false);
    addEventListener("online", on);
    addEventListener("offline", off);
    return () => {
      removeEventListener("online", on);
      removeEventListener("offline", off);
    };
  }, []);
  return online;
}
function Login({ hearing }) {
  const dispatch = useDispatch();
  const go = useNavigate();
  const [name, setName] = useState("clerk");
  const [password, setPassword] = useState("");
  const [id, setId] = useState(hearing ?? "quay");
  const [error, setError] = useState("");
  const submit = async (e) => {
    e.preventDefault();
    setError("");
    try {
      dispatch(
        session.actions.signedIn(await request("login", { name, password })),
      );
      setPassword("");
      if (!hearing) go(`/h/${id}/register`);
    } catch (x) {
      setError(x.message);
    }
  };
  return (
    <form onSubmit={submit} className="login-form">
      <label>
        Desk
        <select value={name} onChange={(e) => setName(e.target.value)}>
          {["clerk", "inspector", "judge"].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      <label>
        Passphrase
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </label>
      {!hearing && (
        <label>
          Hearing
          <input
            value={id}
            pattern="[a-z0-9-]{1,40}"
            onChange={(e) => setId(e.target.value)}
            required
          />
        </label>
      )}
      <button>Enter office</button>
      <p role="alert">{error}</p>
    </form>
  );
}
function Office() {
  const { id, page = "register" } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const { role, token, refresh } = useSelector((s) => s.session);
  const data = useSelector((s) => s.record);
  const online = useOnline();
  const [ops, setOps] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [syncNote, setSyncNote] = useState("");
  const syncing = useRef(false);
  const path = "api/hearing/" + id;
  const reloadOps = () => allOps().then(setOps);
  useEffect(() => {
    dispatch(record.actions.opened(id));
    reloadOps();
  }, [id]);

  // A stored copy is shown until the live record answers.
  useEffect(() => {
    lastSnapshot().then((s) => {
      if (s?.hearing === id && !store.getState().record.charter)
        dispatch(
          record.actions.loaded({
            charter: s.charter,
            events: s.events,
            notes: s.notes,
            stale: s.savedAt,
          }),
        );
    });
  }, [id]);

  async function refreshRecord() {
    const [charter, events, notes, edition] = await Promise.all([
      api("api/charter"),
      api(path + "/events"),
      api(path + "/notes"),
      api(path + "/bulletins"),
    ]);
    if (store.getState().record.id !== id) return; // a superseded hearing
    dispatch(
      record.actions.loaded({
        charter,
        events,
        notes: notes.rows,
        edition,
        stale: null,
      }),
    );
    await saveSnapshot({
      hearing: id,
      charter,
      events,
      notes: notes.rows,
      savedAt: new Date().toISOString(),
    });
  }
  async function sync() {
    if (syncing.current || !store.getState().session.role) return;
    syncing.current = true;
    try {
      const outcome = await flush(
        store.getState().session.role,
        id,
        (payload) => api(path + "/notes", payload),
      );
      setSyncNote(
        outcome === "sent" ? "Queue sent." : `Queue kept: ${outcome}.`,
      );
      await reloadOps();
      if (outcome === "sent") await refreshRecord();
    } finally {
      syncing.current = false;
    }
  }
  // Snapshot first, then subscribe after the last applied version.
  useEffect(() => {
    if (!token || !online) return;
    const stop = new AbortController();
    let timer;
    const connect = async () => {
      try {
        await refreshRecord();
        await sync();
        const after = store.getState().record.events.at(-1)?.version ?? 0;
        await follow(
          `/${path}/feed?after=${after}`,
          store.getState().session.token,
          stop.signal,
          (event) => dispatch(record.actions.decided(event)),
          () => dispatch(record.actions.logged(`subscribed after v${after}`)),
        );
      } catch (e) {
        if (stop.signal.aborted) return;
        dispatch(record.actions.logged("stream lost: " + e.message));
      }
      if (!stop.signal.aborted) timer = setTimeout(connect, 1500);
    };
    connect();
    const slow = setInterval(() => refreshRecord().catch(() => {}), 5000);
    return () => {
      stop.abort();
      clearTimeout(timer);
      clearInterval(slow);
    };
  }, [id, token, online]);

  const query = (changes) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes))
      v === null ? next.delete(k) : next.set(k, v);
    setParams(next);
  };
  const ctx = {
    ...data,
    id,
    path,
    role,
    params,
    query,
    api,
    online,
    ops,
    busy,
    syncNote,
    sync,
    version: params.get("v") === null ? null : Number(params.get("v")),
    go: (to, q) => navigate(`/h/${id}/${to}?${new URLSearchParams(q)}`),
    command: async (action, extra = {}) => {
      setBusy(true);
      setError("");
      try {
        await api(path, {
          action,
          ...extra,
          key: crypto.randomUUID(),
          version: data.events.length,
        });
      } catch (e) {
        setError(e.message);
      }
      await refreshRecord().catch(() => {});
      setBusy(false);
    },
    annotate: async (text, op, version, seen) => {
      const tag = crypto.randomUUID();
      await putOp({
        tag,
        hearing: id,
        actor: role,
        status: "unsent",
        payload: { tag, op, version, text, seen },
      });
      await reloadOps();
      if (navigator.onLine) await sync();
    },
  };
  const pages = {
    register: Register,
    editor: Editor,
    laboratory: Laboratory,
    margins: Margins,
    journal: Journal,
    compare: Compare,
    appeal: Appeal,
  };
  const Page = pages[page] ?? Register;
  const search = params.toString() ? "?" + params : "";
  return (
    <main>
      <header>
        <b>
          POSTMARK / {id} / {role ?? "not signed in"}
        </b>
        {role && (
          <button
            onClick={async () => {
              await request("logout", { refresh }).catch(() => {});
              dispatch(session.actions.signedOut());
            }}
          >
            Sign out
          </button>
        )}
      </header>
      {!online && (
        <p role="status" className="stale">
          Offline. This copy may be stale; saved {data.stale ?? "earlier"}.
        </p>
      )}
      {online && data.stale && (
        <p role="status" className="stale">
          Showing a stored copy from {data.stale}; it may be stale.
        </p>
      )}
      {!role && online && <Login hearing={id} />}
      <h1>{data.charter?.title ?? "Postmark"}</h1>
      <nav>
        {Object.keys(pages).map((p) => (
          <NavLink key={p} to={`/h/${id}/${p}${search}`} className="tab">
            {p}
          </NavLink>
        ))}
      </nav>
      <div role="alert">{error}</div>
      {data.charter && data.id === id ? (
        <Page key={page + id} ctx={ctx} />
      ) : (
        <p>{role ? "Loading record…" : "Sign in to read this hearing."}</p>
      )}
    </main>
  );
}
function Home() {
  const [saved, setSaved] = useState(null);
  const go = useNavigate();
  const role = useSelector((s) => s.session.role);
  useEffect(() => {
    lastSnapshot().then(setSaved);
  }, []);
  return (
    <main className="login">
      <b>OFFICE OF TOMORROW / 01</b>
      <h1>Postmark</h1>
      <p>Temporal correspondence tribunal</p>
      <Login />
      {saved && !role && (
        <button onClick={() => go(`/h/${saved.hearing}/register`)}>
          Open stored copy of {saved.hearing}
        </button>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")).render(
  <Provider store={store}>
    <HashRouter>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/h/:id/:page?" element={<Office />} />
        <Route path="*" element={<Navigate to="/" />} />
      </Routes>
    </HashRouter>
  </Provider>,
);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
