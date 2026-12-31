// State-machine driver, RPC effect runner, event handlers, and command queries for the
// Goal plugin, loaded lazily on the first active session, goal event, or render.

// The bar of each goal status. The glyphs are the plugin's own `icons/*.svg`.
const VIEWS = {
    active: { label: "active", icon: "active", color: "text-interactive" },
    // The AI service failed, and the server tries again by itself.
    waiting: { label: "waiting", icon: "active", color: "status-warning" },
    paused: { label: "paused", icon: "paused", color: "status-warning" },
    complete: { label: "reached", icon: "complete", color: "status-success" },
};
// How often the bar counts on. It shows minutes.
const TICK_S = 20;

const controller = {};

controller.create = function (deps) {
    const I18n = deps.I18n;
    const Sessions = deps.Sessions;
    const Server = deps.Server;
    const Servers = deps.Servers;
    const Toast = deps.Toast;
    const changed = deps.changed;
    const machine = deps.machine;
    const shared = deps.shared;
    const tracksServer = deps.tracksServer;
    const state = machine.new();
    let attachTimer = null;
    // Attempt numbers are unique across snapshots, retries, and independent user commands.
    const timers = new Map();

    function readServer() {
        const server = Servers && typeof Servers.Current === "function" ? Servers.Current() || "" : "";
        if (tracksServer) {
            shared.cachedServer = server;
        }
        return server;
    }

    function currentServer() {
        return shared.cachedServer !== null ? shared.cachedServer : readServer();
    }

    function keyFor(sessionId) {
        return machine.sessionKey(readServer(), sessionId);
    }

    function cancelTimer(attempt) {
        const handle = timers.get(attempt);
        if (handle != null) {
            timers.delete(attempt);
            task.cancel(handle);
        }
    }

    function armTimer(attempt, delay, event) {
        timers.set(attempt, task.delay(delay, () => {
            if (timers.delete(attempt)) {
                dispatch(event);
            }
        }));
    }

    function nowSeconds() {
        return Date.now() / 1000;
    }

    function cancelAttachTimer() {
        if (attachTimer != null) {
            task.cancel(attachTimer);
            attachTimer = null;
        }
    }

    function dispose() {
        shared.disposed = true;
        cancelAttachTimer();
        for (const handle of timers.values()) {
            task.cancel(handle);
        }
        timers.clear();
        if (ticking !== null) {
            task.cancel(ticking);
            ticking = null;
        }
    }

    // Runs one request under `attempt` and settles it once: its answer, or its timeout.
    function guard(attempt, timeout, request, done, timedOut) {
        armTimer(attempt, timeout, timedOut);
        task.spawn(async () => {
            if (!timers.has(attempt)) {
                return;
            }
            // A window without a server (a fixture run) answers nothing.
            let res;
            try {
                res = (await request()) || { ok: false, status: 0, text: "", error: "" };
            } catch (err) {
                res = { ok: false, status: 0, text: "", error: String(err) };
            }
            if (timers.has(attempt)) {
                cancelTimer(attempt);
                dispatch(done(res));
            }
        });
    }

    function run(effects) {
        for (const effect of effects) {
            if (effect.type === "fetch") {
                const attempt = effect.attempt;
                const path = `/api/rpc/hittab.goal/get?location%5Bdirectory%5D=${Server.EncodeUri(effect.directory)}`;
                const body = { input: { sessionID: effect.session } };
                guard(
                    attempt,
                    machine.SNAPSHOT_TIMEOUT,
                    () => Server.RequestAsync("POST", path, body),
                    (res) => {
                        if (!res.ok || res.json === null || typeof res.json !== "object") {
                            return { type: "snapshot.failed", attempt };
                        }
                        const json = res.json;
                        let hasOutput = false;
                        let output;
                        if (Object.prototype.hasOwnProperty.call(json, "output")) {
                            hasOutput = true;
                            output = json.output;
                        } else if (
                            json.data !== null &&
                            typeof json.data === "object" &&
                            Object.prototype.hasOwnProperty.call(json.data, "output")
                        ) {
                            hasOutput = true;
                            output = json.data.output;
                        }
                        if (!hasOutput) {
                            return { type: "snapshot.failed", attempt };
                        }
                        if (output === null) {
                            return { type: "snapshot.loaded", attempt, goal: null };
                        }
                        const parsed = machine.parse(output);
                        if (parsed === null) {
                            return { type: "snapshot.failed", attempt };
                        }
                        return { type: "snapshot.loaded", attempt, goal: parsed };
                    },
                    { type: "snapshot.failed", attempt }
                );
            } else if (effect.type === "schedule-attach") {
                cancelAttachTimer();
                const token = effect.token;
                attachTimer = task.delay(effect.delay, () => {
                    attachTimer = null;
                    dispatch({ type: "attach.due", token, now: nowSeconds() });
                });
            } else if (effect.type === "cancel-attach") {
                cancelAttachTimer();
            } else if (effect.type === "schedule-retry") {
                const attempt = effect.attempt;
                armTimer(attempt, effect.delay, { type: "retry.due", attempt });
            } else if (effect.type === "cancel-timer") {
                cancelTimer(effect.attempt);
            } else if (effect.type === "command") {
                const attempt = effect.attempt;
                const key = effect.key;
                const session = effect.session;
                if (effect.action === "edit") {
                    const path = `/api/rpc/hittab.goal/edit?location%5Bdirectory%5D=${Server.EncodeUri(effect.directory)}`;
                    guard(
                        attempt,
                        machine.COMMAND_TIMEOUT,
                        () => Server.RequestAsync("POST", path, { input: { sessionID: session, objective: effect.objective } }),
                        (res) => {
                            const json = res.json !== null && typeof res.json === "object" ? res.json : {};
                            const output = json.output || (json.data && json.data.output) || {};
                            const problem = typeof output.problem === "string" ? output.problem : null;
                            return { type: "command.settled", key, attempt, error: res.ok ? problem : res.error || "" };
                        },
                        { type: "command.timed-out", key, attempt }
                    );
                    continue;
                }
                const body = { name: "goal", text: effect.action };
                guard(
                    attempt,
                    machine.COMMAND_TIMEOUT,
                    () => Server.RequestAsync("POST", `/api/session/${Server.EncodeUri(session)}/command`, body),
                    (res) => ({
                        type: "command.settled",
                        key,
                        attempt,
                        error: res.ok ? null : res.error || "",
                    }),
                    { type: "command.timed-out", key, attempt }
                );
            } else if (effect.type === "toast-error") {
                Toast.Error(I18n.T("requestFailed"), effect.message);
            }
        }
    }

    // Only the routed session can have a visible pill. Starting a fetch or a retry is not
    // a visual change. A new objective, status, reason or set of enabled menu actions is.
    function shown() {
        const target = state.target;
        if (target == null) {
            return [null, null, false];
        }
        const goal = machine.goal(state, target.key);
        if (goal == null) {
            return [null, null, false];
        }
        return [target.key, goal, machine.busy(state, target.key)];
    }

    function dispatch(event) {
        if (shared.disposed) {
            return;
        }
        const [previous, oldGoal, oldBusy] = shown();
        const effects = machine.step(state, event);
        const [key, goal, busy] = shown();
        shared.hasGoal = goal != null;
        const moved =
            goal != null &&
            oldGoal != null &&
            (goal.status !== oldGoal.status ||
                goal.objective !== oldGoal.objective ||
                goal.updatedAt !== oldGoal.updatedAt ||
                goal.retryAt !== oldGoal.retryAt ||
                goal.reason !== oldGoal.reason);
        if (key !== previous || oldBusy !== busy || moved) {
            changed.Fire();
        }
        run(effects);
    }

    // The goal attaches to the routed session and its folder, again when either changes (including
    // `session.moved` directory updates, which `Sessions.RoutedChanged` tracks). Other session
    // fields (title, cost, messages) leave the goal as it is without triggering a session sweep.
    function attach(session) {
        if (session && session.id !== "") {
            const server = currentServer();
            const key = machine.sessionKey(server, session.id);
            // The machine keeps an attach to its own target as it is (`machine.step`).
            const t = state.target;
            if (t && t.key === key && t.directory === session.directory) {
                return;
            }
            dispatch({
                type: "attach",
                server,
                session: session.id,
                directory: session.directory,
                now: nowSeconds(),
            });
        } else if (state.target != null || state.pace.kind !== "idle") {
            dispatch({ type: "detach" });
        }
    }

    function onServerConnected(up) {
        const server = readServer();
        const routed = Sessions.Routed();
        dispatch({
            type: "server.connected",
            up: Boolean(up),
            server,
            now: nowSeconds(),
            routedSession: routed && routed.id !== "" ? routed.id : null,
            routedDirectory: routed && routed.id !== "" ? routed.directory : null,
        });
        if (up) {
            attach(routed);
        }
    }

    function onGoalChanged(event) {
        const srv = typeof event.serverId === "string" ? event.serverId : readServer();
        const payload = event.data;
        const data =
            payload !== null && typeof payload === "object" && payload.sessionID == null
                ? payload.data
                : payload;
        if (data === null || typeof data !== "object" || typeof data.sessionID !== "string" || data.sessionID === "") {
            dispatch({ type: "invalidate", server: srv, key: null, now: nowSeconds() });
            return;
        }
        const key = machine.sessionKey(srv, data.sessionID);
        if (data.goal === null) {
            dispatch({ type: "changed", key, goal: null });
            return;
        }
        const parsed = machine.parse(data.goal);
        if (parsed !== null) {
            dispatch({ type: "changed", key, goal: parsed });
            return;
        }
        dispatch({ type: "invalidate", server: srv, key, now: nowSeconds() });
    }

    // The session whose bar is open to its lists.
    let opened = null;
    let ticking = null;

    function toggle(key) {
        opened = opened === key ? null : key;
        changed.Fire();
    }

    // Counts the time on while a running goal is on screen.
    function tick() {
        if (ticking !== null) {
            return;
        }
        ticking = task.delay(TICK_S, () => {
            ticking = null;
            const [, goal] = shown();
            if (!shared.disposed && goal != null && goal.status === "active") {
                changed.Fire();
            }
        });
    }

    // The goal the Edit dialog changes, and its words. They stay with it if the person opens another chat.
    let editing = null;

    function openEdit(key, session) {
        const goal = machine.goal(state, key);
        const target = state.target;
        if (goal == null || target == null || target.key !== key) {
            return;
        }
        editing = { key, session, directory: target.directory };
        deps.objective.SetText(goal.objective);
        deps.Dialog.Open("edit");
        deps.objective.Focus();
    }

    function saveEdit() {
        const objective = deps.objective.Text().trim();
        if (editing == null || objective === "" || machine.busy(state, editing.key)) {
            return;
        }
        const { key, session, directory } = editing;
        const goal = machine.goal(state, key);
        closeEdit();
        if (goal == null || goal.objective !== objective) {
            dispatch({ type: "command", key, session, directory, action: "edit", objective });
        }
    }

    function closeEdit() {
        editing = null;
        deps.Dialog.Close();
    }

    function isClearHidden() {
        if (!shared.hasGoal) {
            return true;
        }
        const session = Sessions.Routed();
        return session == null || machine.goal(state, keyFor(session.id)) == null;
    }

    function isClearEnabled() {
        if (!shared.hasGoal) {
            return false;
        }
        const session = Sessions.Routed();
        if (session == null) {
            return false;
        }
        const skey = keyFor(session.id);
        return machine.goal(state, skey) != null && !machine.busy(state, skey);
    }

    function runClear() {
        if (!shared.hasGoal) {
            return false;
        }
        const session = Sessions.Routed();
        if (session == null) {
            return false;
        }
        const skey = keyFor(session.id);
        if (machine.goal(state, skey) == null) {
            return false;
        }
        dispatch({ type: "command", key: skey, session: session.id, action: "clear" });
        return null;
    }

    // Pause and Resume as commands: the send button's cat runs them, and so does the palette.
    function isStanding(status) {
        const session = Sessions.Routed();
        const goal = session == null ? null : machine.goal(state, keyFor(session.id));
        return goal != null && goal.status === status;
    }

    function runAction(action, status) {
        if (!isStanding(status)) {
            return false;
        }
        const session = Sessions.Routed();
        dispatch({ type: "command", key: keyFor(session.id), session: session.id, action });
        return null;
    }

    return {
        I18n,
        changed,
        VIEWS,
        readServer,
        sessionKey: (server, sessionId) => machine.sessionKey(server, sessionId),
        goal: (skey) => machine.goal(state, skey),
        busy: (skey) => machine.busy(state, skey),
        dispatch,
        dispose,
        attach,
        onServerConnected,
        onGoalChanged,
        toggle,
        isOpen: (skey) => opened === skey,
        tick,
        openEdit,
        saveEdit,
        closeEdit,
        isClearHidden,
        isClearEnabled,
        runClear,
        isStanding,
        runAction,
    };
};

module.exports = controller;
