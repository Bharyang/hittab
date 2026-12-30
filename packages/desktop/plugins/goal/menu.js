// The goal's bar and its Edit dialog, loaded lazily with the first goal on screen.

const ui = require("@hittab/ui");

const LINE = Object.freeze({ size: 13, lineHeight: 20, tracking: -0.04, dir: "auto" });
const HEADING = Object.freeze({ size: 12, lineHeight: 18, weight: "medium", color: "text-muted" });
const LISTED = 8;
// The host leaves this much room under the slot. The bar takes it back to touch the composer.
const ROOM = 8;

const menu = {};

// Minutes and hours: seconds would redraw the window all the time.
function clock(minutes) {
    return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function elapsed(goal) {
    if (goal.createdAt === null) {
        return "";
    }
    const end = goal.status === "active" ? Date.now() : goal.updatedAt;
    const minutes = Math.floor((end - goal.createdAt) / 60000);
    return minutes < 1 ? "" : clock(minutes);
}

function list(I18n, key, title, items, mark, color) {
    if (items.length === 0) {
        return [];
    }
    const rows = items.slice(0, LISTED).map((item, index) =>
        ui.row({ key: `${key}-${index}`, w: "full", gap: 8, align: "start" }, [
            ui.text(mark, { size: 13, lineHeight: 20, color }),
            ui.frame({ grow: 1, minW: 0 }, [ui.text(item, { ...LINE, color: "text-chrome", wrap: true })]),
        ])
    );
    return [
        ui.col({ key, w: "full", gap: 2 }, [
            ui.text(items.length > 1 ? `${I18n.T(title)} (${items.length})` : I18n.T(title), HEADING),
            ...rows,
        ]),
    ];
}

// One line: how the goal stands, its words, its time and its buttons. A click on the words opens the rest above.
menu.render = function (view, props, deps) {
    const I18n = deps.I18n;
    const sid = props.sessionId;
    const server = deps.readServer();
    const skey = deps.sessionKey(server, sid);
    const goal = deps.goal(skey);
    if (goal == null) {
        return null;
    }
    if (goal.status === "active") {
        deps.tick();
    }
    const time = elapsed(goal);
    const isWaiting = goal.status === "active" && goal.retryAt !== null;
    const left = isWaiting ? clock(Math.max(1, Math.ceil((goal.retryAt - Date.now()) / 60000))) : "";
    return view.Memo(`goal-bar-${sid}`, `${deps.changed.Version()}:${I18n.Locale().id}:${server}:${time}:${left}`, () => {
        const busy = deps.busy(skey);
        const isOpen = deps.isOpen(skey);
        const look = deps.VIEWS[isWaiting ? "waiting" : goal.status];
        const button = (icon, labelKey, onPress) =>
            ui.iconButton({
                key: `goal-${labelKey}`,
                icon,
                variant: "ghost-muted",
                size: "small",
                label: I18n.T(labelKey),
                help: I18n.T(labelKey),
                disabled: busy,
                onPress,
            });
        const command = (action) => () => deps.dispatch({ type: "command", key: skey, session: sid, action });
        const title = I18n.T(look.label, { time: left });
        const line = [
            ui.row(
                {
                    key: "goal-summary",
                    grow: 1,
                    minW: 0,
                    gap: 8,
                    align: "center",
                    role: "button",
                    focusable: true,
                    label: `${title}: ${goal.objective}`,
                    onPress: () => deps.toggle(skey),
                },
                [
                    ui.icon(look.icon, { size: 16, color: look.color }),
                    ui.text(title, { ...LINE, weight: "medium", color: "text-chrome", noWrap: true }),
                    ui.frame({ grow: 1, minW: 0 }, [
                        ui.text(goal.objective.replace(/\s+/g, " "), { ...LINE, color: "text-muted", truncate: true, noWrap: true }),
                    ]),
                ]
            ),
        ];
        if (time !== "") {
            line.push(ui.text(time, { key: "goal-time", size: 12, lineHeight: 18, tabular: true, noWrap: true, color: "text-muted" }));
        }
        const buttons = [button("delete", goal.status === "complete" ? "dismiss" : "clear", command("clear"))];
        if (goal.status === "active") {
            buttons.push(button("pause", "pause", command("pause")));
        } else if (goal.status === "paused") {
            buttons.push(button("resume", "resume", command("resume")));
        }
        buttons.push(button("edit", "edit", () => deps.openEdit(skey, sid)));
        line.push(ui.row({ key: "goal-actions", gap: 2, align: "center" }, buttons));

        const parts = [];
        if (isOpen) {
            parts.push(
                ui.col({ key: "goal-details", w: "full", maxH: 280, scrollY: true, px: 12, pt: 10, pb: 4, gap: 10, role: "region", focusable: true, label: I18n.T("details") }, [
                    ...(isWaiting ? [ui.text(I18n.T("waitingNote"), { ...LINE, color: "text-muted", wrap: true })] : []),
                    ui.text(goal.objective, { ...LINE, color: "text-chrome", wrap: true, selectable: true }),
                    ...list(I18n, "goal-done", "done", goal.finished, "\u2713", "status-success"),
                    ...list(I18n, "goal-left", "left", goal.left, "\u25CB", "text-muted"),
                    // Without lists, the last reason is all there is to say.
                    ...(goal.reason !== null && (goal.status === "paused" || goal.finished.length + goal.left.length === 0)
                        ? [ui.text(goal.reason, { ...LINE, color: "text-muted", wrap: true, selectable: true })]
                        : []),
                ])
            );
        }
        parts.push(ui.row({ key: "goal-line", w: "full", h: 36, pl: 12, pr: 6, gap: 8, align: "center" }, line));
        return ui.row({ key: "goal-room", w: "full", px: 12, mb: -ROOM }, [
            ui.col({ key: "goal-bar", grow: 1, minW: 0, fill: "surface-1", border: "border-base", borderWidth: 0.5, corners: [12, 12, 0, 0], clip: true }, parts),
        ]);
    });
};

// The words of the goal, to change. Enter starts a new line, and Mod+Enter saves.
menu.renderEdit = function (objective, deps) {
    const I18n = deps.I18n;
    return ui.col({ key: "goal-edit-dialog", w: "full" }, [
        ui.row({ w: "full", pad: 16, align: "center" }, [
            ui.text(I18n.T("editTitle"), { size: 13, weight: "medium", lineHeight: 16, tracking: -0.04, color: "text-chrome" }),
        ]),
        ui.col({ w: "full", px: 16, gap: 8 }, [
            ui.field({
                key: "goal-objective-field",
                editor: objective,
                placeholder: I18n.T("editPlaceholder"),
                label: I18n.T("editTitle"),
                multiline: true,
                w: "full",
                dir: "auto",
                onSubmit: () => deps.saveEdit(),
            }),
            ui.text(I18n.T("editNote"), { size: 12, lineHeight: 18, wrap: true, color: "text-muted" }),
        ]),
        ui.row({ w: "full", pad: 16, gap: 8, justify: "end" }, [
            ui.button({ key: "goal-edit-cancel", text: I18n.T("cancel"), onPress: () => deps.closeEdit() }),
            ui.button({
                key: "goal-edit-save",
                text: I18n.T("save"),
                variant: "primary",
                disabled: objective.Text().trim() === "",
                onPress: () => deps.saveEdit(),
            }),
        ]),
    ]);
};

module.exports = menu;
