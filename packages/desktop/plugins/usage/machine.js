// Usage dialog state machine (`usage/machine.ts`): `loading`, `refreshing` (shows cached limits
// while the fresh read runs), `ready`, `signed-out`, and `failed`. Every in-flight read and its
// timeout carry an attempt number so stale answers are dropped.

const machine = {};

// Seconds one request may take.
machine.TIMEOUT_S = 15;
// Seconds before a pending limits read gives up. A read refused while the server is still
// starting is sent again until then, so opening the dialog right after launch works.
machine.LOAD_S = 30;
machine.RETRY_S = 1;

// Whether a refused read is worth sending again: no connection yet, or the server isn't ready.
machine.retries = (res) => !res.ok && (res.status === 0 || res.status >= 500);

// Whether `attempt` is still the read this dialog waits for.
machine.waits = (open, attempt) =>
    open != null && (open.load.status === "loading" || open.load.status === "refreshing") && open.load.attempt === attempt;

function beginLoad(open, cached) {
    const attempt = open.issued + 1;
    open.issued = attempt;
    if (cached != null) {
        open.load = { status: "refreshing", attempt, info: cached };
    } else {
        open.load = { status: "loading", attempt };
    }
    return { type: "sync", attempt };
}

machine.open = function (directory, model, credits, cached) {
    const state = {
        directory,
        model,
        credits,
        load: { status: "failed" },
        issued: 0,
    };
    const effect = beginLoad(state, cached);
    return [state, effect];
};

// `transitionUsageDialog`.
machine.step = function (open, event) {
    const waiting =
        open.load.status === "loading" || open.load.status === "refreshing" ? open.load.attempt : null;

    if (event.type === "retry") {
        if (open.load.status === "failed") {
            return beginLoad(open, null);
        }
        return null;
    }

    if (waiting !== event.attempt) {
        return null;
    }

    if (event.type === "loaded") {
        if (event.info != null) {
            open.load = { status: "ready", info: event.info };
        } else {
            open.load = { status: "signed-out" };
        }
        return null;
    }

    if (event.type === "failed" || event.type === "timed-out") {
        open.load = { status: "failed" };
        return null;
    }

    return null;
};

module.exports = machine;
