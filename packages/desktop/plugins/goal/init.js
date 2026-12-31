// Desktop's built-in Goal plugin (`packages/gui-plugins/src/goal`): the session's `/goal` as a
// bar joined to the top of its composer: the goal and how long it has run, with Delete, Pause or
// Resume, and Edit beside it. A click opens it to what is done and what is still to do. The server's goal
// plugin owns the goal and serves it over its RPC (`hittab.goal`): `get` reads it, `changed`
// keeps it current, the actions run `/goal pause|resume|clear` as the session's command, and
// Edit rewords it with `edit`.

const plugin = require("@hittab/plugin");

let _machine = null;
function getMachine() {
    return _machine || (_machine = require("./machine.js"));
}
let _controllerMod = null;
function getControllerMod() {
    return _controllerMod || (_controllerMod = require("./controller.js"));
}
let _menuMod = null;
function getMenuMod() {
    return _menuMod || (_menuMod = require("./menu.js"));
}

module.exports = plugin.defineWindow((ctx) => {
    const I18n = ctx.GetService("I18n");
    const Sessions = ctx.GetService("Sessions");
    const Server = ctx.GetService("Server");
    const Servers = ctx.GetService("Servers");
    const Toast = ctx.GetService("Toast");
    const Dialog = ctx.GetService("Dialog");
    // The words in the Edit dialog.
    const objective = ctx.CreateEditor("");
    // Fired on every real change: it redraws the window and keys the menu's memo.
    const changed = ctx.CreateSignal();
    // Write-through cache kept fresh by `Server.Connected` (sorted ahead of
    // `Sessions.RoutedChanged` in `fire_watched`) when that signal exists.
    const tracksServer = Server.Connected != null;
    // `machine.goal` is only ever non-null for `state.target.key` (detached entries become
    // `stale` or `empty`), so `shared.hasGoal` tracks `shown()[1] != null` across every `dispatch`.
    const shared = { disposed: false, hasGoal: false, cachedServer: null };
    let controller = null;

    function getController() {
        if (controller === null) {
            controller = getControllerMod().create({
                I18n,
                Sessions,
                Server,
                Servers,
                Toast,
                Dialog,
                objective,
                changed,
                machine: getMachine(),
                shared,
                tracksServer,
            });
        }
        return controller;
    }

    ctx.Disposing.Connect(() => {
        shared.disposed = true;
        if (controller !== null) {
            controller.dispose();
        }
    });

    function attach(session) {
        if (controller !== null || (session && session.id !== "")) {
            getController().attach(session);
        }
    }
    Sessions.RoutedChanged.Connect(attach);
    if (tracksServer) {
        Server.Connected.Connect((up) => {
            if (controller !== null) {
                controller.onServerConnected(up);
                return;
            }
            shared.cachedServer = Servers && typeof Servers.Current === "function" ? Servers.Current() || "" : "";
            const routed = Sessions.Routed();
            if (up && routed && routed.id !== "") {
                getController().attach(routed);
            }
        });
    }
    attach(Sessions.Routed());

    Server.OnEvent("rpc.hittab.goal.changed").Connect((event) => {
        getController().onGoalChanged(event);
    });

    ctx.AddSlot({
        id: "goal",
        at: "composer.before",
        // Other plugins' content stays above it: the bar touches the composer.
        order: 1000,
        render(view, props) {
            if (!shared.hasGoal || props.draft || !props.sessionId) {
                return null;
            }
            return getMenuMod().render(view, props, getController());
        },
    });

    ctx.AddDialog({
        id: "edit",
        title: I18n.T("editTitle"),
        render: (view) =>
            view.Memo("goal-edit", `${objective.Version()}:${I18n.Locale().id}`, () =>
                getMenuMod().renderEdit(objective, getController())
            ),
    });

    ctx.AddCommand({
        id: "clear",
        title: I18n.T("clearCommand"),
        description: I18n.T("clearDescription"),
        keywords: "goal clear dismiss reached remove",
        section: "session",
        requiresSession: true,
        hidden: () => !shared.hasGoal || getController().isClearHidden(),
        enabled: () => shared.hasGoal && getController().isClearEnabled(),
        run: () => (shared.hasGoal ? getController().runClear() : false),
    });

    for (const [id, status] of [
        ["pause", "active"],
        ["resume", "paused"],
    ]) {
        ctx.AddCommand({
            id,
            title: I18n.T(id),
            keywords: "goal",
            section: "session",
            requiresSession: true,
            hidden: () => !shared.hasGoal || !getController().isStanding(status),
            run: () => (shared.hasGoal ? getController().runAction(id, status) : false),
        });
    }
});
