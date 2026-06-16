#!/usr/bin/env bun
import {
  BoxRenderable,
  InputRenderable,
  SelectRenderable,
  TextRenderable,
  TextareaRenderable,
  createCliRenderer,
  type CliRenderer,
  type SelectOption,
} from "@opentui/core";
import {
  auditMonth,
  getUpdatesDir,
  listClients,
  todayIso,
  writeUpdate,
  isValidDate,
  type DraftUpdate,
} from "./storage.ts";

type Screen =
  | "menu"
  | "pick-client"
  | "new-client"
  | "date"
  | "hours"
  | "notes"
  | "confirm"
  | "saved"
  | "audit";

interface AppState {
  screen: Screen;
  draft: Partial<DraftUpdate>;
  clients: string[];
  savedPath?: string;
  message?: string;
  renderer: CliRenderer;
}

const NEW_CLIENT = "__NEW__";

async function main() {
  const renderer = await createCliRenderer({ exitOnCtrlC: true });
  const state: AppState = {
    screen: "menu",
    draft: { date: todayIso() },
    clients: await listClients(),
    renderer,
  };

  const teardown = (code: number, err?: unknown) => {
    try {
      renderer.destroy();
    } catch {}
    if (err) console.error(err);
    process.exit(code);
  };
  process.on("uncaughtException", (err) => teardown(1, err));
  process.on("unhandledRejection", (err) => teardown(1, err));
  process.on("SIGTERM", () => teardown(0));
  process.on("SIGHUP", () => teardown(0));

  let cleanup: (() => void) | null = null;

  const render = async () => {
    try {
      if (cleanup) {
        cleanup();
        cleanup = null;
      }
      for (const child of [...renderer.root.getChildren()]) {
        renderer.root.remove(child.id!);
      }
      cleanup = await mount(renderer, state, render);
    } catch (err) {
      teardown(1, err);
    }
  };

  await render();
}

async function mount(
  renderer: CliRenderer,
  state: AppState,
  rerender: () => Promise<void>,
): Promise<() => void> {
  switch (state.screen) {
    case "menu":
      return mountMenu(renderer, state, rerender);
    case "pick-client":
      return mountPickClient(renderer, state, rerender);
    case "new-client":
      return mountNewClient(renderer, state, rerender);
    case "date":
      return mountDate(renderer, state, rerender);
    case "hours":
      return mountHours(renderer, state, rerender);
    case "notes":
      return mountNotes(renderer, state, rerender);
    case "confirm":
      return mountConfirm(renderer, state, rerender);
    case "saved":
      return mountSaved(renderer, state, rerender);
    case "audit":
      return mountAudit(renderer, state, rerender);
  }
}

function chrome(
  renderer: CliRenderer,
  title: string,
  hint: string,
): { root: BoxRenderable; body: BoxRenderable } {
  const root = new BoxRenderable(renderer, {
    id: "screen-root",
    flexDirection: "column",
    flexGrow: 1,
    padding: 1,
  });
  const header = new BoxRenderable(renderer, {
    id: "screen-header",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 1,
  });
  header.add(new TextRenderable(renderer, { id: "title", content: `▸ ${title}` }));
  header.add(new TextRenderable(renderer, { id: "brand", content: "wrkdy" }));
  const body = new BoxRenderable(renderer, {
    id: "screen-body",
    flexDirection: "column",
    flexGrow: 1,
  });
  const footer = new TextRenderable(renderer, {
    id: "footer",
    content: hint,
    marginTop: 1,
  });
  root.add(header);
  root.add(body);
  root.add(footer);
  return { root, body };
}

function mountMenu(
  renderer: CliRenderer,
  state: AppState,
  rerender: () => Promise<void>,
): () => void {
  const { root, body } = chrome(renderer, "Main menu", "↑/↓ move · enter select · ctrl-c quit");

  const options: SelectOption[] = [
    { name: "New update", description: "Log hours for a client", value: "new" },
    { name: "Audit current month", description: "Hours per client this month", value: "audit" },
    { name: "Quit", description: "Exit wrkdy", value: "quit" },
  ];
  const select = new SelectRenderable(renderer, {
    id: "menu-select",
    options,
    showDescription: true,
    wrapSelection: true,
    flexGrow: 1,
    focusedBackgroundColor: "transparent",
    selectedBackgroundColor: "transparent",
  });
  body.add(select);
  renderer.root.add(root);
  select.focus();

  const onSelect = async (_index: number, opt: SelectOption) => {
    if (opt.value === "new") {
      state.draft = { date: todayIso() };
      state.clients = await listClients();
      state.screen = state.clients.length > 0 ? "pick-client" : "new-client";
      await rerender();
    } else if (opt.value === "audit") {
      state.screen = "audit";
      await rerender();
    } else {
      try { state.renderer.destroy(); } catch {}
      process.exit(0);
    }
  };
  select.on("itemSelected", onSelect);

  return () => select.off("itemSelected", onSelect);
}

function mountPickClient(
  renderer: CliRenderer,
  state: AppState,
  rerender: () => Promise<void>,
): () => void {
  const { root, body } = chrome(renderer, "Pick client", "↑/↓ move · enter select · esc back");

  const options: SelectOption[] = [
    ...state.clients.map((c) => ({ name: c, description: "Existing client", value: c })),
    { name: "+ New client", description: "Add a new client", value: NEW_CLIENT },
  ];
  const select = new SelectRenderable(renderer, {
    id: "client-select",
    options,
    showDescription: true,
    flexGrow: 1,
    focusedBackgroundColor: "transparent",
    selectedBackgroundColor: "transparent",
  });
  body.add(select);
  renderer.root.add(root);
  select.focus();

  const onSelect = async (_index: number, opt: SelectOption) => {
    if (opt.value === NEW_CLIENT) {
      state.screen = "new-client";
    } else {
      state.draft.client = opt.value;
      state.screen = "date";
    }
    await rerender();
  };
  select.on("itemSelected", onSelect);

  const offEsc = onEsc(renderer, async () => {
    state.screen = "menu";
    await rerender();
  });

  return () => {
    select.off("itemSelected", onSelect);
    offEsc();
  };
}

function mountNewClient(
  renderer: CliRenderer,
  state: AppState,
  rerender: () => Promise<void>,
): () => void {
  const { root, body } = chrome(renderer, "New client name", "enter to continue · esc back");

  body.add(new TextRenderable(renderer, { id: "label", content: "Client name:" }));
  const input = new InputRenderable(renderer, {
    id: "client-input",
    placeholder: "Acme Co",
    value: state.draft.client ?? "",
  });
  body.add(input);
  renderer.root.add(root);
  input.focus();

  const onEnter = async () => {
    const v = input.value.trim();
    if (!v) return;
    state.draft.client = v;
    state.screen = "date";
    await rerender();
  };
  input.on("enter", onEnter);

  const offEsc = onEsc(renderer, async () => {
    state.screen = state.clients.length > 0 ? "pick-client" : "menu";
    await rerender();
  });

  return () => {
    input.off("enter", onEnter);
    offEsc();
  };
}

function mountDate(
  renderer: CliRenderer,
  state: AppState,
  rerender: () => Promise<void>,
): () => void {
  const { root, body } = chrome(renderer, "Date", "enter to continue · esc back");

  body.add(
    new TextRenderable(renderer, {
      id: "label",
      content: `Date (YYYY-MM-DD) for ${state.draft.client}:`,
    }),
  );
  const input = new InputRenderable(renderer, {
    id: "date-input",
    value: state.draft.date ?? todayIso(),
  });
  body.add(input);
  const errorText = new TextRenderable(renderer, { id: "err", content: "" });
  body.add(errorText);
  renderer.root.add(root);
  input.focus();

  const onEnter = async () => {
    const v = input.value.trim();
    if (!isValidDate(v)) {
      errorText.content = "Invalid date — use YYYY-MM-DD";
      return;
    }
    state.draft.date = v;
    state.screen = "hours";
    await rerender();
  };
  input.on("enter", onEnter);

  const offEsc = onEsc(renderer, async () => {
    state.screen = state.draft.client && state.clients.includes(state.draft.client)
      ? "pick-client"
      : "new-client";
    await rerender();
  });

  return () => {
    input.off("enter", onEnter);
    offEsc();
  };
}

function mountHours(
  renderer: CliRenderer,
  state: AppState,
  rerender: () => Promise<void>,
): () => void {
  const { root, body } = chrome(renderer, "Hours", "enter to continue · esc back");

  body.add(new TextRenderable(renderer, { id: "label", content: "Hours worked (e.g. 1.5):" }));
  const input = new InputRenderable(renderer, {
    id: "hours-input",
    value: state.draft.hours != null ? String(state.draft.hours) : "",
    placeholder: "1.5",
  });
  body.add(input);
  const errorText = new TextRenderable(renderer, { id: "err", content: "" });
  body.add(errorText);
  renderer.root.add(root);
  input.focus();

  const onEnter = async () => {
    const v = input.value.trim();
    const n = Number.parseFloat(v);
    if (!Number.isFinite(n) || n <= 0) {
      errorText.content = "Enter a positive number";
      return;
    }
    state.draft.hours = n;
    state.screen = "notes";
    await rerender();
  };
  input.on("enter", onEnter);

  const offEsc = onEsc(renderer, async () => {
    state.screen = "date";
    await rerender();
  });

  return () => {
    input.off("enter", onEnter);
    offEsc();
  };
}

function mountNotes(
  renderer: CliRenderer,
  state: AppState,
  rerender: () => Promise<void>,
): () => void {
  const { root, body } = chrome(renderer, "Notes", "ctrl-s save & continue · esc back");

  body.add(
    new TextRenderable(renderer, {
      id: "label",
      content: "What did you work on? (multi-line, ctrl-s when done)",
    }),
  );
  const ta = new TextareaRenderable(renderer, {
    id: "notes-input",
    initialValue: state.draft.notes ?? "",
    placeholder: "Finished the migration; pushed a draft PR for review.",
    flexGrow: 1,
    minHeight: 5,
    keyBindings: [
      { name: "s", ctrl: true, action: "submit" },
    ],
  });
  body.add(ta);
  renderer.root.add(root);
  ta.focus();

  const onSubmit = async () => {
    const text = ta.editBuffer.getText().trim();
    if (!text) return;
    state.draft.notes = text;
    state.screen = "confirm";
    await rerender();
  };
  ta.onSubmit = onSubmit;

  const offEsc = onEsc(renderer, async () => {
    state.screen = "hours";
    await rerender();
  });

  return () => {
    ta.onSubmit = undefined;
    offEsc();
  };
}

function mountConfirm(
  renderer: CliRenderer,
  state: AppState,
  rerender: () => Promise<void>,
): () => void {
  const { root, body } = chrome(renderer, "Confirm", "enter save · esc cancel back to notes");

  const d = state.draft as DraftUpdate;
  body.add(new TextRenderable(renderer, { id: "c1", content: `Client : ${d.client}` }));
  body.add(new TextRenderable(renderer, { id: "c2", content: `Date   : ${d.date}` }));
  body.add(new TextRenderable(renderer, { id: "c3", content: `Hours  : ${d.hours}` }));
  body.add(new TextRenderable(renderer, { id: "c4", content: "Notes  :", marginTop: 1 }));
  for (const line of d.notes.split(/\r?\n/)) {
    body.add(new TextRenderable(renderer, { id: `n-${Math.random()}`, content: `  ${line}` }));
  }

  const options: SelectOption[] = [
    { name: "Save", description: "Write the markdown file", value: "save" },
    { name: "Back", description: "Edit the notes", value: "back" },
  ];
  const select = new SelectRenderable(renderer, {
    id: "confirm-select",
    options,
    marginTop: 1,
    minHeight: 4,
    focusedBackgroundColor: "transparent",
    selectedBackgroundColor: "transparent",
  });
  body.add(select);
  renderer.root.add(root);
  select.focus();

  const onSelect = async (_index: number, opt: SelectOption) => {
    if (opt.value === "save") {
      const path = await writeUpdate(d);
      state.savedPath = path;
      state.screen = "saved";
    } else {
      state.screen = "notes";
    }
    await rerender();
  };
  select.on("itemSelected", onSelect);

  const offEsc = onEsc(renderer, async () => {
    state.screen = "notes";
    await rerender();
  });

  return () => {
    select.off("itemSelected", onSelect);
    offEsc();
  };
}

function mountSaved(
  renderer: CliRenderer,
  state: AppState,
  rerender: () => Promise<void>,
): () => void {
  const { root, body } = chrome(renderer, "Saved", "enter back to menu · ctrl-c quit");

  body.add(new TextRenderable(renderer, { id: "s1", content: "✓ Update saved" }));
  body.add(
    new TextRenderable(renderer, {
      id: "s2",
      content: state.savedPath ?? "",
      marginTop: 1,
    }),
  );

  const options: SelectOption[] = [
    { name: "Back to menu", description: "Return to main menu", value: "menu" },
    { name: "Log another", description: "Start a new update", value: "again" },
  ];
  const select = new SelectRenderable(renderer, {
    id: "saved-select",
    options,
    marginTop: 1,
    minHeight: 4,
    focusedBackgroundColor: "transparent",
    selectedBackgroundColor: "transparent",
  });
  body.add(select);
  renderer.root.add(root);
  select.focus();

  const onSelect = async (_index: number, opt: SelectOption) => {
    if (opt.value === "again") {
      state.draft = { date: todayIso() };
      state.clients = await listClients();
      state.screen = state.clients.length > 0 ? "pick-client" : "new-client";
    } else {
      state.screen = "menu";
    }
    await rerender();
  };
  select.on("itemSelected", onSelect);

  return () => select.off("itemSelected", onSelect);
}

function mountAudit(
  renderer: CliRenderer,
  state: AppState,
  rerender: () => Promise<void>,
): () => void {
  void state;
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const monthLabel = now.toLocaleString("en-US", { month: "long", year: "numeric" });

  const { root, body } = chrome(renderer, `Audit · ${monthLabel}`, "enter back to menu · esc back");

  body.add(
    new TextRenderable(renderer, {
      id: "audit-loading",
      content: "Loading…",
    }),
  );
  renderer.root.add(root);

  let cancelled = false;
  (async () => {
    const totals = await auditMonth(year, month);
    if (cancelled) return;
    body.remove("audit-loading");

    if (totals.length === 0) {
      body.add(
        new TextRenderable(renderer, {
          id: "audit-empty",
          content: "No updates logged for this month yet.",
        }),
      );
    } else {
      const nameW = Math.max(6, ...totals.map((t) => t.client.length));
      const header = `${pad("Client", nameW)}  ${pad("Hours", 8)}  Entries`;
      body.add(new TextRenderable(renderer, { id: "audit-h", content: header }));
      body.add(
        new TextRenderable(renderer, {
          id: "audit-rule",
          content: "─".repeat(header.length),
        }),
      );
      let grandHours = 0;
      let grandEntries = 0;
      for (const t of totals) {
        grandHours += t.hours;
        grandEntries += t.entries;
        body.add(
          new TextRenderable(renderer, {
            id: `row-${t.client}`,
            content: `${pad(t.client, nameW)}  ${pad(t.hours.toFixed(2), 8)}  ${t.entries}`,
          }),
        );
      }
      body.add(
        new TextRenderable(renderer, {
          id: "audit-rule2",
          content: "─".repeat(header.length),
          marginTop: 1,
        }),
      );
      body.add(
        new TextRenderable(renderer, {
          id: "audit-total",
          content: `${pad("Total", nameW)}  ${pad(grandHours.toFixed(2), 8)}  ${grandEntries}`,
        }),
      );
    }
    body.add(
      new TextRenderable(renderer, {
        id: "audit-dir",
        content: `Source: ${getUpdatesDir()}`,
        marginTop: 1,
      }),
    );
  })();

  const offEnter = onKey(renderer, ["return", "enter"], async () => {
    state.screen = "menu";
    await rerender();
  });
  const offEsc = onEsc(renderer, async () => {
    state.screen = "menu";
    await rerender();
  });

  return () => {
    cancelled = true;
    offEnter();
    offEsc();
  };
}

function pad(s: string, w: number): string {
  if (s.length >= w) return s;
  return s + " ".repeat(w - s.length);
}

function onEsc(renderer: CliRenderer, cb: () => void | Promise<void>): () => void {
  return onKey(renderer, ["escape"], cb);
}

function onKey(
  renderer: CliRenderer,
  names: string[],
  cb: () => void | Promise<void>,
): () => void {
  const handler = (key: { name: string }) => {
    if (names.includes(key.name)) {
      void cb();
    }
  };
  renderer.keyInput.on("keypress", handler);
  return () => renderer.keyInput.off("keypress", handler);
}

await main();
