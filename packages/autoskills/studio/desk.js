const $ = (selector) => document.querySelector(selector);

const session = deskSession();

const state = {
  data: null,
  filter: "home", // home | all | project | system | plugins | discover | agent:<drawer>
  query: "",
  sort: { key: "name", direction: 1 }, // name | description | instructions (tokens)
  selected: null, // library id, or registry name for skills in the catalog
  agent: null, // agent whose context the overview shows
  checked: new Set(),
  detail: null, // instructions and files of the selected installed skill
  file: null,
  diff: null,
  busy: false,
};

// Start the authenticated scan while the browser initializes formatters and controls.
reload().catch((error) => {
  $("#title").textContent = "Could not read your skills";
  $("#summary").textContent = error.message;
});

// ── Helpers ──────────────────────────────────────────────────

const escapeHtml = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const number = new Intl.NumberFormat("en-US").format;
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const plural = (n, word) => `${number(n)} ${word}${n === 1 ? "" : "s"}`;
const breakable = (path) => escapeHtml(path).replaceAll(/[/\\]/g, "$&<wbr>");
const listNames = new Intl.ListFormat("en", { type: "conjunction" });

function shortPath(path) {
  const { projectDir, homeDir } = state.data;
  if (path.startsWith(projectDir)) return path.slice(projectDir.length + 1);
  return path.startsWith(homeDir) ? "~" + path.slice(homeDir.length) : path;
}

let statusTimer;
function setStatus(message, sticky = false) {
  clearTimeout(statusTimer);
  $("#status").textContent = message;
  if (message && !sticky) statusTimer = setTimeout(() => setStatus(""), 7000);
}

// Keep the session in this tab across refreshes, out of copyable links and
// persistent storage. A new dashboard process always creates a fresh token.
function deskSession() {
  const token = new URLSearchParams(location.hash.slice(1)).get("session");
  if (token && /^[\w-]{43}$/.test(token)) {
    history.replaceState({ token }, "", location.pathname);
    return token;
  }
  return history.state?.token;
}

window.addEventListener("hashchange", () => {
  // Pasting the full CLI link into an already open tab only changes the
  // fragment. In-page links such as #list should retain the current session.
  if (location.hash.startsWith("#session=")) location.reload();
  else if (session) history.replaceState({ token: session }, "");
});

async function api(path, body, signal) {
  if (!session) throw new Error("Open the full dashboard link from your terminal.");
  const headers = { Authorization: "Bearer " + session };
  if (body) headers["Content-Type"] = "application/json";
  const res = await fetch(path, {
    signal,
    method: body ? "POST" : "GET",
    headers,
    body: body && JSON.stringify(body),
    mode: "same-origin",
    redirect: "error",
    credentials: "omit",
  });
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || "Request failed");
  return result;
}

// ── Model ────────────────────────────────────────────────────

const agentOf = (drawer) => drawer.split("/")[0];
const labelOf = (drawer) =>
  state.data.agentsByDrawer.get(drawer)?.label ||
  drawer.replace(/^\./, "").replace(/^./, (c) => c.toUpperCase());

/** Whether an agent can load a skill, directly or by reading the shared folder. */
function reaches(skill, agent) {
  if (!skill.enabled) return false;
  return skill.placements.some(
    (p) =>
      !p.broken &&
      (agentOf(p.drawer) === agent.drawer || (agent.readsShared && p.drawer === ".agents")),
  );
}

/** Registry record of a skill installed in this project, if AutoSkills knows it. */
function recordOf(skill) {
  if (skill.scope !== "project" || !skill.placements.some((p) => p.drawer === ".agents")) return;
  const record = state.data.byName.get(skill.folder);
  return record?.managed ? record : undefined;
}

function visibleSkills(query = state.query.trim().toLowerCase()) {
  const { key, direction } = state.sort;
  const group = state.data.groups.get(state.filter) ?? [];
  const skills = query ? group.filter((s) => s.search.includes(query)) : group;
  // The library already comes sorted by name.
  if (key === "name") return direction > 0 ? skills : skills.toReversed();
  return skills.toSorted((a, b) => direction * (a.tokens[key] - b.tokens[key]));
}

const selectedSkill = () => state.data.byId.get(state.selected);

function whereText(skill) {
  if (skill.plugin === "claude.ai") return "Synced from claude.ai";
  if (skill.plugin) return `${skill.plugin} plugin`;
  const drawers = [...new Set(skill.placements.map((p) => agentOf(p.drawer)))];
  const names = drawers.map(labelOf);
  return names.length > 3
    ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`
    : names.join(", ");
}

function badgeOf(skill) {
  if (skill.broken) return ["Broken link", "bad"];
  if (!skill.enabled) return ["Off", ""];
  const status = recordOf(skill)?.status;
  if (status === "update") return ["Update", "new"];
  if (status === "modified") return ["Edited", ""];
  return null;
}

// ── Rendering ────────────────────────────────────────────────

function render() {
  const focused = document.activeElement?.dataset?.key;
  // Replacing the content of a scrolled area makes browsers lose its position.
  const scrolled = [$("main"), $(".side")].map((area) => [area, area.scrollTop]);
  renderNav();
  renderNotices();
  renderList();
  renderSelection();
  renderDetail();
  if (focused && !document.querySelector("dialog[open]"))
    document.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  for (const [area, top] of scrolled) area.scrollTop = top;
}

function renderNav() {
  const { agentTargets, catalog } = state.data;
  const count = (filter) => state.data.groups.get(filter)?.length || 0;
  const item = (filter, label, n) =>
    `<li><button data-key="nav:${escapeHtml(filter)}" data-filter="${escapeHtml(filter)}"
      ${state.filter === filter ? 'aria-current="page"' : ""}>
      <span>${escapeHtml(label)}</span><span class="count">${n}</span></button></li>`;
  const scopes = [
    ["all", "All"],
    ["project", "Project"],
    ["system", "Global"],
    ["plugins", "Plugins"],
  ];
  const agents = agentTargets
    .map((a) => ["agent:" + a.drawer, a.label])
    .filter(([filter]) => count(filter) || state.filter === filter);
  $("#nav").innerHTML = `
    <ul class="scopes">${item("home", "Overview", "")}${scopes.map(([f, label]) => item(f, label, count(f))).join("")}</ul>
    ${agents.length ? `<h2 class="by-agent">Agents</h2><ul class="by-agent">${agents.map(([f, label]) => item(f, label, count(f))).join("")}</ul>` : ""}
    <ul class="discover">${item("discover", "Discover", catalog.length)}</ul>`;
  // Narrow windows have no room for the agent list, so they get this menu instead.
  $("#agent").hidden = ["home", "discover"].includes(state.filter) || !agents.length;
  $(".search").hidden = state.filter === "home";
  $("#agent").innerHTML =
    `<option value="all">Any agent</option>` +
    agents
      .map(
        ([f, label]) =>
          `<option value="${escapeHtml(f)}">${escapeHtml(label)} (${count(f)})</option>`,
      )
      .join("");
  $("#agent").value = state.filter.startsWith("agent:") ? state.filter : "all";
}

const FILTERS = {
  all: ["All installed", ""],
  project: ["This project", "Only available inside this project"],
  system: ["Global", "Available in every project"],
  plugins: ["Plugins and synced", "Turn off what you do not need in Claude Code"],
};

function renderHead(skills) {
  const { data, filter } = state;
  if (filter === "home") {
    $("#title").textContent = "Overview";
    $("#summary").textContent = data.detected.length
      ? `This project uses ${listNames.format(data.detected)}`
      : "";
    return;
  }
  if (filter === "discover") {
    $("#title").textContent = "Discover";
    $("#summary").textContent = data.detected.length
      ? `Detected in this project: ${listNames.format(data.detected)}`
      : "No known technologies detected in this project";
    return;
  }
  const agent = filter.startsWith("agent:") && filter.slice(6);
  const [title, note] =
    agent === ".agents"
      ? ["Shared", "Lives in .agents/skills, which several agents read"]
      : agent
        ? [labelOf(agent), "Everything this agent can load here"]
        : FILTERS[filter];
  // Agents keep every description in context, so this is what the installed skills always cost.
  const tokens = skills.reduce((sum, s) => sum + s.tokens.description, 0);
  $("#title").textContent = title;
  $("#summary").textContent = [
    note,
    !skills.length
      ? ""
      : plural(skills.length, "skill") + (agent ? `, ~${number(tokens)} tokens per session` : ""),
  ]
    .filter(Boolean)
    .join(". ");
}

function brokenPlacements() {
  return state.data.library.flatMap((s) => s.placements.filter((p) => p.broken));
}

function renderNotices() {
  const { skills } = state.data;
  const updates = skills.filter((s) => s.status === "update").length;
  const missing = skills.filter((s) => s.status === "missing").length;
  const broken = brokenPlacements().length;
  const notice = (text, action, label) =>
    `<div class="notice"><span>${text}</span>
      <button class="btn ${action === "update-all" ? "primary" : ""}" data-key="notice:${action}" data-action="${action}">${label}</button></div>`;
  const showProject = ["home", "all", "project"].includes(state.filter);
  $("#notices").innerHTML =
    (updates && showProject
      ? notice(`${plural(updates, "update")} available`, "update-all", "Update all")
      : "") +
    (missing && showProject
      ? notice(
          `${plural(missing, "skill")} in skills-lock.json but not on disk`,
          "restore-missing",
          "Reinstall",
        )
      : "") +
    (broken && state.filter !== "discover"
      ? notice(`${plural(broken, "link")} to files that no longer exist`, "clean-links", "Clean up")
      : "");
}

const tokenCell = (skill, key, label) =>
  `<span class="tokens ${key}">${skill.broken ? "" : compact.format(skill.tokens[key])}<span class="sr-only"> tokens ${label}</span></span>`;

function columnsHtml() {
  const column = (key, label) => {
    const active = state.sort.key === key;
    const order = state.sort.direction > 0 ? "ascending" : "descending";
    return `<button class="${key}" data-key="sort:${key}" data-sort="${key}"
      aria-label="Sort by ${key === "name" ? "name" : label.toLowerCase().replace("/", " per ")}${active ? ", " + order : ""}">${label}${
        active ? `<span aria-hidden="true">${state.sort.direction > 0 ? " ↑" : " ↓"}</span>` : ""
      }</button>`;
  };
  return `<div class="columns">${column("name", "Name")}<span class="agents-column">Agents</span>
    ${column("description", "Tokens/session")}${column("instructions", "Tokens/use")}</div>`;
}

const TRASH = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5" /></svg>`;

const removeButton = (skill) =>
  `<button class="remove" data-key="remove:${skill.id}" data-uninstall="${skill.id}"
    aria-label="Uninstall ${escapeHtml(skill.name)}" title="Uninstall">
    ${TRASH}</button>`;

const syncedSwitch = (skill, key = "synced") =>
  `<input type="checkbox" role="switch" data-key="${key}:${skill.id}" data-synced="${skill.id}"
    ${skill.enabled ? "checked" : ""} aria-label="${escapeHtml(skill.name)} in Claude Code" />`;

const pluginSwitch = (plugin, key = "plugin") =>
  `<input type="checkbox" role="switch" data-key="${key}:${escapeHtml(plugin.id)}"
    data-plugin="${escapeHtml(plugin.id)}" ${plugin.enabled ? "checked" : ""}
    aria-label="${escapeHtml(plugin.name)} plugin" />`;

function pluginRow(plugin) {
  const id = escapeHtml(plugin.id);
  const count = state.data.pluginCounts.get(plugin.id) ?? 0;
  const facts = [
    plugin.scope === "synced" ? "Synced from claude.ai" : `From ${plugin.source}`,
    { project: "only in this project", local: "only in this project" }[plugin.scope],
    count ? plural(count, "skill") : "no skills",
  ].filter(Boolean);
  return `<li class="row plugin ${plugin.enabled ? "" : "off"}">
    <div class="open"><span class="name">${escapeHtml(plugin.name)}${plugin.version ? ` <small>${escapeHtml(plugin.version)}</small>` : ""}${plugin.enabled ? "" : ` <em class="badge">Off</em>`}</span>
      <span class="desc">${escapeHtml(facts.join(", "))}</span></div>
    ${pluginSwitch(plugin)}
    ${
      plugin.scope === "synced"
        ? "<span></span>"
        : `<button class="remove" data-key="remove-plugin:${id}" data-uninstall-plugin="${id}"
            aria-label="Uninstall ${escapeHtml(plugin.name)} plugin" title="Uninstall plugin">${TRASH}</button>`
    }</li>`;
}

function syncedSection(skills) {
  if (!skills.length) return "";
  const on = skills.filter((s) => s.enabled).length;
  return `<section><div class="bar"><h2>Synced from claude.ai <span class="count">${skills.length}</span></h2>
    <button class="btn" data-key="synced-all" data-action="${on ? "synced-off" : "synced-on"}">${on ? "Turn all off" : "Turn all on"}</button></div>
    <ul>${skills.map(skillRow).join("")}</ul></section>`;
}

// Rows depend on one immutable snapshot plus selection state. Only reuse the
// neutral markup. A refresh creates new records and releases the old cache.
function cachedRow(render, key) {
  const rows = new WeakMap();
  return (item) => {
    if (item[key] === state.selected || state.checked.has(item[key])) return render(item);
    let html = rows.get(item);
    if (html === undefined) {
      html = render(item);
      rows.set(item, html);
    }
    return html;
  };
}

const skillRow = cachedRow((skill) => {
  const badge = badgeOf(skill);
  const id = escapeHtml(skill.id);
  return `<li class="row ${skill.enabled ? "" : "off"}" ${state.selected === skill.id ? "data-selected" : ""}>
    ${
      skill.plugin
        ? "<span></span>"
        : `<label class="check"><input type="checkbox" data-key="check:${id}" data-check="${id}"
            ${state.checked.has(skill.id) ? "checked" : ""}
            aria-label="Select ${escapeHtml(skill.name)}" /></label>`
    }
    <button class="open" data-key="row:${id}" data-open="${id}" ${state.selected === skill.id ? 'aria-current="true"' : ""}>
      <span class="name">${escapeHtml(skill.name)}${skill.origin.creator ? ` <small>${escapeHtml(skill.origin.creator)}</small>` : ""}${badge ? ` <em class="badge ${badge[1]}">${badge[0]}</em>` : ""}</span>
      <span class="desc">${escapeHtml(skill.description || "No description")}</span>
      <span class="where">${escapeHtml(whereText(skill))}</span>
      ${tokenCell(skill, "description", "per session")}
      ${tokenCell(skill, "instructions", "when used")}
    </button>
    ${skill.plugin === "claude.ai" ? syncedSwitch(skill) : skill.plugin ? "<span></span>" : removeButton(skill)}</li>`;
}, "id");

/** Why a skill is recommended, like "For Bun, found in bun.lock". */
function reasonText(item) {
  if (!item.sources.length) return "";
  const evidence = item.reasons.filter((r) => !item.sources.includes(r));
  return (
    `For ${listNames.format(item.sources)}` +
    (evidence.length ? `, found in ${listNames.format(evidence)}` : "")
  );
}

const catalogRow = cachedRow((item) => {
  const name = escapeHtml(item.name);
  const installed = item.status !== "available";
  const review = { warning: "Has warnings", pending: "Not reviewed" }[item.security.status];
  return `<li class="row catalog" ${state.selected === item.name ? "data-selected" : ""}>
    <button class="open" data-key="row:${name}" data-open="${name}" ${state.selected === item.name ? 'aria-current="true"' : ""}>
      <span class="name">${name} <small>${escapeHtml(item.source.split("/")[0])}</small>${review ? ` <em class="badge">${review}</em>` : ""}</span>
      <span class="desc">${escapeHtml(reasonText(item) || item.source)}</span>
    </button>
    ${
      installed
        ? `<span class="fixed">Installed</span>`
        : `<button class="btn" data-key="install:${name}" data-install="${name}" aria-label="Install ${name}">Install</button>`
    }</li>`;
}, "name");

const section = (title, rows) =>
  rows.length
    ? `<section><h2>${title} <span class="count">${rows.length}</span></h2><ul>${rows.join("")}</ul></section>`
    : "";

// ── Overview ─────────────────────────────────────────────────

// Fixed colors, so a source looks the same whichever agent is shown.
const SOURCES = [
  ["project", "This project", "project"],
  ["system", "Global", "system"],
  ["synced", "claude.ai", "plugins"],
  ["plugin", "Plugins", "plugins"],
];
const sourceOf = (skill) =>
  skill.plugin ? (skill.plugin === "claude.ai" ? "synced" : "plugin") : skill.scope;
const sessionTokens = (skills) => skills.reduce((sum, s) => sum + s.tokens.description, 0);
const loadedBy = (agent) => state.data.loaded.get(agent.drawer);

function donutHtml(parts, total) {
  const GAP = parts.length > 1 ? 0.8 : 0;
  let start = 0;
  const arcs = parts.map(({ id, tokens }) => {
    const share = (100 * tokens) / total;
    const arc = `<circle class="arc ${id}" data-source="${id}" cx="60" cy="60" r="50" pathLength="100"
      stroke-dasharray="${Math.max(0.4, share - GAP)} 100" stroke-dashoffset="${-start}" />`;
    start += share;
    return arc;
  });
  return `<div class="donut"><svg viewBox="0 0 120 120" aria-hidden="true">${arcs.join("")}</svg>
    <p><strong id="donut-value">${number(total)}</strong><span id="donut-label">tokens per session</span></p></div>`;
}

function heavyRow(skill) {
  const source = sourceOf(skill);
  const [, label] = SOURCES.find(([id]) => id === source);
  return `<li data-source="${source}"><button class="heavy-open" data-key="heavy:${skill.id}" data-open="${skill.id}">
      <i class="${source}"></i><span class="heavy-name">${escapeHtml(skill.name)}<small>${label}</small></span>
      ${tokenCell(skill, "description", "per session")}${tokenCell(skill, "instructions", "when used")}</button>
    ${skill.plugin === "claude.ai" ? syncedSwitch(skill, "heavy-synced") : skill.plugin ? "<span></span>" : removeButton(skill)}</li>`;
}

function contextHtml() {
  const agents = state.data.agentTargets.filter(
    (a) => a.drawer !== ".agents" && sessionTokens(loadedBy(a)),
  );
  if (!agents.length) return "";
  const cost = (agent) => sessionTokens(loadedBy(agent));
  const agent =
    agents.find((a) => a.drawer === state.agent) ||
    agents.reduce((a, b) => (cost(b) > cost(a) ? b : a));
  const skills = loadedBy(agent);
  const total = sessionTokens(skills);
  const parts = SOURCES.map(([id, label, filter]) => {
    const own = skills.filter((s) => sourceOf(s) === id);
    return { id, label, filter, count: own.length, tokens: sessionTokens(own) };
  }).filter((p) => p.tokens);
  const heaviest = skills
    .toSorted((a, b) => b.tokens.description - a.tokens.description)
    .slice(0, 6);
  return `<div class="cards">
    <section class="card"><div class="bar"><h2>What loads every session</h2>
      <select id="home-agent" data-key="home-agent" aria-label="Agent">${agents
        .map(
          (a) =>
            `<option value="${escapeHtml(a.drawer)}" ${a === agent ? "selected" : ""}>${escapeHtml(a.label)}</option>`,
        )
        .join("")}</select></div>
      <div class="context">${donutHtml(parts, total)}
        <ul class="legend">${parts
          .map(
            (
              p,
            ) => `<li><button data-key="source:${p.id}" data-source="${p.id}" data-filter="${p.filter}"
              data-tokens="${p.tokens}" data-label="${p.label}">
              <i class="${p.id}"></i><span>${p.label}<small>${plural(p.count, "skill")}</small></span>
              <span class="value">${number(p.tokens)}<small>${Math.round((100 * p.tokens) / total)}%</small></span></button></li>`,
          )
          .join("")}</ul></div></section>
    <section class="card"><h2>Heaviest skills</h2>
      <p class="note">${
        skills.length > heaviest.length
          ? `These ${heaviest.length} are ${Math.round((100 * sessionTokens(heaviest)) / total)}% of what ${escapeHtml(agent.label)} loads every session`
          : "Every skill this agent loads"
      }</p>
      <div class="heavy-head" aria-hidden="true"><span>Tokens/session</span><span>Tokens/use</span></div>
      <ul class="heavy">${heaviest.map(heavyRow).join("")}</ul></section></div>`;
}

const suggestions = () => state.data.recommended.filter((i) => i.status === "available");

/** Project skills that AutoSkills cannot relate to anything found in the project. */
function unrelatedSkills() {
  return state.data.library.filter(
    (s) => s.scope === "project" && !s.plugin && state.data.unmatched.has(s.folder),
  );
}

function homeHtml() {
  const suggested = suggestions();
  const unrelated = unrelatedSkills();
  return `${contextHtml()}
    <section><div class="bar"><h2>Recommended for this project</h2>${
      suggested.length > 1
        ? `<button class="btn" data-key="install-all" data-action="install-suggested">Install all ${suggested.length}</button>`
        : ""
    }</div>${
      suggested.length
        ? `<ul>${suggested.map(catalogRow).join("")}</ul>`
        : `<p class="none">${
            state.data.detected.length
              ? "You already have every skill we recommend for this stack."
              : "We could not detect the technologies of this project."
          } <button class="link" data-filter="discover">Browse the catalog</button></p>`
    }</section>
    ${
      unrelated.length
        ? `<section><h2>You may not need these</h2>
          <p class="note">They are in this project, but nothing we detected uses them.</p>
          <ul>${unrelated.map(skillRow).join("")}</ul></section>`
        : ""
    }`;
}

/** Point at one part of the chart, or at the total when there is none. */
function highlightSource(id) {
  const chart = $(".context");
  if (!chart) return;
  const item = id && chart.querySelector(`button[data-source="${id}"]`);
  for (const arc of chart.querySelectorAll(".arc"))
    arc.classList.toggle("dim", !!item && arc.dataset.source !== id);
  const buttons = [...chart.querySelectorAll("button[data-source]")];
  const total = buttons.reduce((sum, b) => sum + Number(b.dataset.tokens), 0);
  $("#donut-value").textContent = number(item ? Number(item.dataset.tokens) : total);
  $("#donut-label").textContent = item ? item.dataset.label : "tokens per session";
}

function renderList() {
  const query = state.query.trim().toLowerCase();
  let html;
  if (state.filter === "home") {
    renderHead([]);
    html = homeHtml();
  } else if (state.filter === "discover") {
    const found = (item) => item.search.includes(query);
    const suggested = suggestions().filter(found);
    const featured = new Set(suggested);
    const rest = state.data.catalog.filter((i) => !featured.has(i) && found(i));
    renderHead([]);
    html =
      section("Recommended for this project", suggested.map(catalogRow)) +
      section("Everything else", rest.map(catalogRow));
  } else {
    const skills = visibleSkills(query);
    renderHead(state.data.groups.get(state.filter) ?? []);
    const rows = (test) => skills.filter(test).map(skillRow);
    html =
      (state.filter === "plugins"
        ? section(
            "Plugins",
            state.data.plugins.filter((p) => p.search.includes(query)).map(pluginRow),
          )
        : "") +
      (skills.length ? columnsHtml() : "") +
      section(
        "This project",
        rows((s) => !s.plugin && s.scope === "project"),
      ) +
      section(
        "Global",
        rows((s) => !s.plugin && s.scope === "system"),
      ) +
      section(
        "Skills from plugins",
        rows((s) => s.plugin && s.plugin !== "claude.ai"),
      ) +
      syncedSection(skills.filter((s) => s.plugin === "claude.ai"));
  }
  $("#list").dataset.view = state.filter;
  $("#list").innerHTML =
    html ||
    (state.query
      ? `<p class="empty">Nothing matches “${escapeHtml(state.query)}”.</p>`
      : `<div class="empty"><p>No skills here yet.</p>
          <button class="btn" data-filter="discover">Discover skills</button></div>`);
}

function renderSelection() {
  const bar = $("#selection");
  bar.hidden = !state.checked.size;
  bar.innerHTML = `<span>${state.checked.size} selected</span>
    <button class="btn" data-key="clear" data-action="clear-selection">Clear</button>
    <button class="btn danger" data-key="uninstall-many" data-action="uninstall-selected">Uninstall</button>`;
}

function agentRow(skill, agent) {
  const { drawer, label } = agent;
  const own = skill.placements.find((p) => p.drawer === drawer);
  const shared = skill.placements.some((p) => p.drawer === ".agents" && !p.broken);
  const source = skill.placements[0];
  let note = "";
  let control;
  if (own === source && own.kind !== "symlink") {
    note = "Original files";
    control = `<span class="fixed">On</span>`;
  } else if (own && own.kind !== "symlink") {
    note = "Has its own copy";
    control = `<button class="btn" data-key="copy:${own.id}" data-remove-copy="${own.id}">Remove copy</button>`;
  } else if (!own && agent.readsShared && shared) {
    note = "Reads it from Shared";
    control = `<span class="fixed">On</span>`;
  } else {
    if (own) note = own.broken ? "Broken link" : "Linked";
    control = `<input type="checkbox" role="switch" data-key="agent:${escapeHtml(drawer)}"
      data-agent="${escapeHtml(drawer)}" ${own ? "checked" : ""}
      ${skill.broken && !own ? "disabled" : ""} aria-label="${escapeHtml(label)}" />`;
  }
  return `<li><span>${escapeHtml(label)}${note ? `<small>${note}</small>` : ""}</span>${control}</li>`;
}

function agentsHtml(skill) {
  if (skill.plugin === "claude.ai")
    return `<ul class="agents"><li><span>Claude Code</span>${syncedSwitch(skill, "detail-synced")}</li></ul>
      <p>It comes from your claude.ai account. Turn it off here for every project, or remove it on claude.ai.</p>`;
  const plugin = state.data.plugins.find((p) => p.id === skill.pluginId);
  if (plugin) {
    const count = state.data.pluginCounts.get(plugin.id) ?? 0;
    return `<ul class="agents"><li><span>Claude Code</span>${pluginSwitch(plugin, "detail-plugin")}</li></ul>
      <p>It comes with the <strong>${escapeHtml(plugin.name)}</strong> plugin. The switch turns off the whole plugin${count > 1 ? ` and its ${count} skills` : ""}.</p>
      ${
        plugin.scope === "synced"
          ? "<p>To remove it, use your claude.ai account.</p>"
          : `<div class="actions"><button class="btn danger" data-key="detail-remove-plugin" data-uninstall-plugin="${escapeHtml(plugin.id)}">Uninstall plugin</button></div>`
      }`;
  }
  if (skill.plugin)
    return `<p>Comes with the <strong>${escapeHtml(skill.plugin)}</strong> plugin for
      ${escapeHtml(labelOf(agentOf(skill.placements[0].drawer)))}. Use that agent to update or remove the plugin.</p>`;
  const agents = state.data.agentTargets.filter((a) => a.scopes.includes(skill.scope));
  const on = agents.filter(
    (a) => reaches(skill, a) || skill.placements.some((p) => p.drawer === a.drawer),
  );
  const main = agents.filter(
    (a) => on.includes(a) || [".agents", ".claude", ".codex", ".cursor"].includes(a.drawer),
  );
  const more = agents.filter((a) => !main.includes(a));
  const rows = (items) =>
    `<ul class="agents">${items.map((a) => agentRow(skill, a)).join("")}</ul>`;
  return (
    rows(main) +
    (more.length
      ? `<details id="more-agents"><summary>${plural(more.length, "more agent")}</summary>${rows(more)}</details>`
      : "")
  );
}

function factsHtml(facts) {
  return facts
    .filter(([, value]) => value)
    .map(([key, value]) => `<div><dt>${key}</dt><dd>${value}</dd></div>`)
    .join("");
}

function repoLink(repo) {
  const label = escapeHtml(repo);
  if (!/^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(repo)) return label;
  return `<a href="https://github.com/${label}" target="_blank" rel="noopener noreferrer">${label}</a>`;
}

function originFacts(origin) {
  const date = (value) =>
    value && !Number.isNaN(Date.parse(value))
      ? new Date(value).toLocaleDateString("en", { dateStyle: "medium" })
      : "";
  const [installed, updated] = [date(origin.installedAt), date(origin.updatedAt)];
  return [
    ["Creator", escapeHtml(origin.creator || "Not stated in its files")],
    ["Repository", origin.repo && repoLink(origin.repo)],
    ["Version", origin.version && escapeHtml(origin.version)],
    ["License", origin.license && escapeHtml(origin.license)],
    ["Installed", installed],
    ["Updated", updated !== installed && updated],
  ];
}

function registryFacts(item) {
  if (!item.scripts) return '<p role="status">Loading details…</p>';
  const { security } = item;
  const review = {
    ok: "No issues found",
    info: "Reviewed, with notes",
    warning: "Has warnings",
    pending: "Not reviewed yet",
  }[security.status];
  const facts = [
    ["Security review", [review, security.summary, ...security.findings].join(". ")],
    ["Scripts", item.scripts.join(", ")],
    ["External commands", item.networkHints.join(", ")],
  ];
  return `<dl>${facts
    .filter(([, value]) => value)
    .map(([key, value]) => `<div><dt>${key}</dt><dd>${escapeHtml(value)}</dd></div>`)
    .join("")}</dl>`;
}

function diffHtml() {
  if (!state.diff) return "";
  return `<section><h3>Changes in this update</h3>${state.diff
    .map(
      (f) => `<p class="path">${breakable(f.file)} (${escapeHtml(f.change)})</p>
      ${
        f.lines?.length
          ? `<pre class="diff">${f.lines.map((l) => `<span class="${l.startsWith("+") ? "plus" : "minus"}">${escapeHtml(l)}</span>`).join("")}</pre>`
          : ""
      }${f.truncated ? "<p>Only the first lines are shown.</p>" : ""}`,
    )
    .join("")}</section>`;
}

function filesHtml(skill) {
  if (skill.broken || state.detail?.id !== skill.id) return "";
  const { files } = state.detail;
  const current = state.file?.path || "SKILL.md";
  const { html, content } = state.file || state.detail;
  const others = files.filter((f) => f !== "SKILL.md");
  const picker = others.length
    ? `<select id="file" data-key="file" aria-label="File">${["SKILL.md", ...others]
        .map(
          (f) =>
            `<option ${f === current ? "selected" : ""} value="${escapeHtml(f)}">${escapeHtml(f)}</option>`,
        )
        .join("")}</select>`
    : "";
  return `<section id="contents"><div class="bar"><h3>Contents</h3>${picker}</div>
    <div class="prose">${html ?? `<pre tabindex="0">${escapeHtml(content)}</pre>`}</div></section>`;
}

function installedDetail(skill) {
  const record = recordOf(skill);
  const update = record?.status === "update";
  const scope = skill.plugin
    ? whereText(skill)
    : skill.scope === "project"
      ? "Installed in this project"
      : "Installed globally, for every project";
  return `
    <p class="lead">${escapeHtml(skill.description || "No description.")}</p>
    ${
      skill.plugin
        ? ""
        : `<div class="actions">
      ${update ? `<button class="btn primary" data-key="update" data-action="update">Update</button>` : ""}
      ${update && !state.diff ? `<button class="btn" data-key="diff" data-action="diff">See changes</button>` : ""}
      <button class="btn danger" data-key="uninstall" data-action="uninstall">Uninstall</button></div>`
    }
    ${record?.status === "modified" ? "<p>You have edited this skill, so AutoSkills will not update or uninstall it.</p>" : ""}
    ${diffHtml()}
    <section><h3>Available to</h3>${agentsHtml(skill)}</section>
    <section><h3>Tokens</h3><dl class="cost">
      <div><dt>Per session</dt><dd>~${number(skill.tokens.description)}</dd></div>
      <div><dt>When used</dt><dd>~${number(skill.tokens.instructions)}</dd></div>
    </dl><p>Agents always load the description. They read the full SKILL.md only when they use the skill.</p></section>
    <section><h3>Origin</h3><dl>${factsHtml(originFacts(skill.origin))}</dl></section>
    <section><h3>Details</h3><dl>
      <div><dt>Scope</dt><dd>${escapeHtml(scope)}</dd></div>
      <div><dt>Location</dt><dd class="path">${breakable(shortPath(skill.placements[0].path))}</dd></div>
    </dl>${record ? registryFacts(record) : ""}</section>
    ${filesHtml(skill)}`;
}

function catalogDetail(item) {
  const agents = state.data.agents.map((a) =>
    a === "universal" ? "Shared" : labelOf("." + a.replace(/-(code|cli)$/, "")),
  );
  return `
    ${item.sources.length ? `<p class="lead">${escapeHtml(reasonText(item))}.</p>` : ""}
    ${
      item.status === "available"
        ? `<div class="actions"><button class="btn primary" data-key="install" data-action="install">Install in this project</button></div>
           <p>Installs for ${escapeHtml(listNames.format(agents))}. You can change the agents afterwards.</p>`
        : `<p>Already in this project.</p>`
    }
    <section><h3>Origin</h3><dl>${factsHtml([
      ["Creator", escapeHtml(item.source.split("/")[0])],
      ["Repository", repoLink(item.source)],
      ["Commit", escapeHtml(item.commit.slice(0, 7))],
    ])}</dl></section>
    <section><h3>Details</h3>${registryFacts(item)}</section>`;
}

function renderDetail() {
  const panel = $("#detail");
  const skill = selectedSkill();
  const item = skill || state.data.byName.get(state.selected);
  panel.hidden = !item;
  document.body.classList.toggle("has-detail", !!item);
  if (!item) return panel.replaceChildren();
  const same = panel.dataset.id === state.selected;
  const scroll = same ? panel.scrollTop : 0;
  const expanded = same && $("#more-agents")?.open;
  panel.dataset.id = state.selected;
  panel.innerHTML = `<header><h2 id="detail-title">${escapeHtml(item.name)}</h2>
    <button class="close" data-key="close" data-action="close" aria-label="Close details">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button></header>
    ${skill ? installedDetail(skill) : catalogDetail(item)}`;
  if (expanded && $("#more-agents")) $("#more-agents").open = true;
  panel.scrollTop = scroll;
}

// ── Actions ──────────────────────────────────────────────────

async function reload() {
  // Keep the wire format compact. All views share the same catalog objects,
  // so recommendations cannot also appear in the rest of Discover.
  const data = await api("/api/snapshot?view=summary");
  data.byName = new Map(data.catalog.map((item) => [item.name, item]));
  data.byId = new Map(data.library.map((item) => [item.id, item]));
  data.agentsByDrawer = new Map(data.agentTargets.map((agent) => [agent.drawer, agent]));
  data.recommended = data.recommended.map((name) => data.byName.get(name));
  data.skills = data.catalog.filter((item) => item.status !== "available");
  data.unmatched = new Set(data.unmatched);
  data.groups = new Map([
    ["all", data.library],
    ["project", []],
    ["system", []],
    ["plugins", []],
  ]);
  for (const item of data.catalog)
    item.search = [item.name, item.skill, ...item.sources].join(" ").toLowerCase();
  data.plugins.sort((a, b) => a.name.localeCompare(b.name));
  for (const plugin of data.plugins)
    plugin.search = [plugin.name, plugin.source].join(" ").toLowerCase();
  data.pluginCounts = new Map();
  data.loaded = new Map();
  for (const skill of data.library) {
    const key = skill.plugin ? "plugins" : skill.scope;
    data.groups.get(key).push(skill);
    skill.search = [skill.name, skill.description, skill.plugin, skill.origin.creator]
      .join(" ")
      .toLowerCase();
    if (skill.pluginId)
      data.pluginCounts.set(skill.pluginId, (data.pluginCounts.get(skill.pluginId) || 0) + 1);
  }
  for (const agent of data.agentTargets) {
    const skills = data.library.filter((skill) => reaches(skill, agent));
    data.groups.set("agent:" + agent.drawer, skills);
    data.loaded.set(
      agent.drawer,
      skills.filter((skill) => !skill.broken),
    );
  }
  state.data = data;
  const name = state.data.projectDir.split(/[\\/]/).findLast(Boolean);
  $("#project").textContent = name;
  $("#project").title = state.data.projectDir;
  const ids = data.byId;
  state.checked = new Set([...state.checked].filter((id) => ids.has(id)));
  if (!ids.has(state.selected) && !data.byName.has(state.selected)) state.selected = null;
  render();
  const selected = data.byName.get(state.selected);
  if (selected && !selected.scripts) await open(selected.name);
}

/** Run one change at a time, then show what is really on disk. */
async function change(progress, task) {
  if (state.busy) return;
  state.busy = true;
  setStatus(progress, true);
  let message;
  try {
    message = await task();
  } catch (error) {
    message = error.message;
  }
  try {
    await reload();
  } catch (error) {
    message = error.message;
  }
  state.busy = false;
  setStatus(message);
}

function confirmAction({ title, body, action, danger }) {
  const dialog = $("#confirm");
  $("#confirm-title").textContent = title;
  $("#confirm-body").innerHTML = body;
  $("#confirm-ok").textContent = action;
  $("#confirm-ok").className = "btn " + (danger ? "danger" : "primary");
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
  });
}

let preview;

function beginPreview() {
  preview?.abort();
  preview = new AbortController();
  return preview.signal;
}

function selectRow(id) {
  const previous = $("#list .row[data-selected]");
  previous?.removeAttribute("data-selected");
  previous?.querySelector(".open")?.removeAttribute("aria-current");
  if (id) {
    const button = document.querySelector('[data-key="row:' + CSS.escape(id) + '"]');
    button?.setAttribute("aria-current", "true");
    button?.closest(".row")?.setAttribute("data-selected", "");
  }
}

async function open(id) {
  const signal = beginPreview();
  state.selected = id;
  state.detail = state.file = state.diff = null;
  selectRow(id);
  renderDetail();
  try {
    if (!selectedSkill()) {
      const item = state.data.byName.get(id);
      if (!item || item.scripts) return;
      const info = await api("/api/catalog?name=" + encodeURIComponent(id), undefined, signal);
      if (signal.aborted || state.selected !== id) return;
      if (info.registryHash !== item.registryHash)
        throw new Error("The catalog changed. Reload the dashboard.");
      item.security = info.security;
      item.scripts = info.scripts;
      renderDetail();
      return;
    }
    const detail = await api(
      "/api/skills/" + encodeURIComponent(id) + "?view=desk",
      undefined,
      signal,
    );
    if (signal.aborted || state.selected !== id) return;
    state.detail = detail;
    renderDetail();
  } catch (error) {
    if (!signal.aborted) {
      const pending = $("#detail [role=status]");
      if (pending) pending.textContent = "Could not load details.";
      setStatus(error.message);
    }
  }
}

async function openFile(path) {
  const signal = beginPreview();
  const id = state.selected;
  try {
    const url = `/api/skills/${encodeURIComponent(id)}/file?view=desk&path=${encodeURIComponent(path)}`;
    const file = path === "SKILL.md" ? null : await api(url, undefined, signal);
    if (signal.aborted || state.selected !== id) return;
    const focused = document.activeElement?.id === "file";
    state.file = file;
    renderDetail();
    if (focused) $("#file")?.focus({ preventScroll: true });
  } catch (error) {
    if (!signal.aborted) setStatus(error.message);
  }
}

function closeDetail() {
  preview?.abort();
  const id = state.selected;
  state.selected = null;
  selectRow(null);
  renderDetail();
  document.querySelector(`[data-key="${CSS.escape("row:" + id)}"]`)?.focus();
}

function setFilter(filter) {
  // A detail stays open only while moving between lists of installed skills.
  if ([filter, state.filter].some((f) => ["home", "discover"].includes(f))) {
    preview?.abort();
    state.selected = null;
  }
  state.filter = filter;
  // Never leave skills selected that the list no longer shows.
  state.checked.clear();
  render();
  $("main").scrollTop = 0;
}

async function uninstall(ids) {
  const selected = new Set(ids);
  const skills = state.data.library.filter((s) => selected.has(s.id) && !s.plugin);
  if (!skills.length) return;
  const hasGlobal = skills.some((s) => s.scope === "system");
  const ok = await confirmAction({
    title:
      skills.length === 1 ? `Uninstall ${skills[0].name}?` : `Uninstall ${skills.length} skills?`,
    body: `<ul class="targets">${skills
      .map(
        (s) => `<li><strong>${escapeHtml(s.name)}</strong>
        <span>${s.scope === "project" ? "This project" : "Global"}: ${escapeHtml(whereText(s))}</span></li>`,
      )
      .join("")}</ul>
      <p>${hasGlobal ? "Global skills disappear from every project. " : ""}The files are deleted from disk.</p>`,
    action: "Uninstall",
    danger: true,
  });
  if (!ok) return;
  await change("Uninstalling…", async () => {
    const { removed, errors } = await api("/api/uninstall", { ids: skills.map((s) => s.id) });
    const done = removed.length ? `Uninstalled ${plural(removed.length, "skill")}. ` : "";
    if (!errors.length) return done;
    const failed = errors.map((e) => state.data.byId.get(e.id)?.name);
    return `${done}Could not uninstall ${listNames.format(failed)}: ${errors[0].error}`;
  });
}

const RELOAD = "Run /reload-plugins or restart open Claude Code sessions to apply it.";

const setSynced = (skills, enabled) =>
  change("Saving…", async () => {
    await api("/api/synced", { ids: skills.map((s) => s.id), enabled });
    const what = skills.length === 1 ? skills[0].name : plural(skills.length, "skill");
    return `Turned ${enabled ? "on" : "off"} ${what} in Claude Code`;
  });

const setPlugin = (plugin, enabled) =>
  change("Saving…", async () => {
    await api("/api/plugins", { id: plugin.id, action: enabled ? "enable" : "disable" });
    return `Turned ${enabled ? "on" : "off"} ${plugin.name}. ${RELOAD}`;
  });

async function uninstallPlugin(id) {
  const plugin = state.data.plugins.find((p) => p.id === id);
  const skills = state.data.library.filter((s) => s.pluginId === id);
  const ok = await confirmAction({
    title: `Uninstall the ${plugin.name} plugin?`,
    body: `${skills.length ? `<p>Its skills go with it: ${escapeHtml(listNames.format(skills.map((s) => s.name)))}.</p>` : ""}
      <p>${plugin.scope === "user" ? "It disappears from every project" : "It disappears from this project"}, along with its commands, hooks and saved data.</p>`,
    action: "Uninstall",
    danger: true,
  });
  if (!ok) return;
  await change("Uninstalling…", async () => {
    await api("/api/plugins", { id, action: "uninstall" });
    return `Uninstalled ${plugin.name}. ${RELOAD}`;
  });
}

async function removeCopy(id) {
  const skill = selectedSkill();
  const copy = skill.placements.find((p) => p.id === id);
  const ok = await confirmAction({
    title: `Remove the ${labelOf(copy.drawer)} copy?`,
    body: `<p class="path">${breakable(shortPath(copy.path))}</p>
      <p>These files are deleted from disk. The other copies of ${escapeHtml(skill.name)} stay.</p>`,
    action: "Remove copy",
    danger: true,
  });
  if (!ok) return;
  await change("Removing copy…", async () => {
    const { errors } = await api("/api/remove", { ids: [id] });
    return errors.length ? errors[0].error : `Removed the ${labelOf(copy.drawer)} copy`;
  });
}

async function cleanLinks() {
  const broken = brokenPlacements();
  const ok = await confirmAction({
    title: `Remove ${plural(broken.length, "broken link")}?`,
    body: `<ul class="targets">${broken.map((p) => `<li class="path">${breakable(shortPath(p.path))}</li>`).join("")}</ul>
      <p>They point to files that no longer exist. No skill files are deleted.</p>`,
    action: "Remove links",
  });
  if (!ok) return;
  await change("Cleaning up…", async () => {
    const { removed, errors } = await api("/api/clean-broken-links", {
      ids: broken.map((p) => p.id),
    });
    return (
      `Removed ${plural(removed.length, "link")}` +
      (errors.length ? `. Skipped ${errors.length}: ${errors[0].error}` : "")
    );
  });
}

async function install(items, updating, follow = false) {
  const risky = items.filter((i) => ["warning", "pending"].includes(i.security.status));
  const verb = updating ? "Update" : "Install";
  if (risky.length) {
    const ok = await confirmAction({
      title: "Check these before continuing",
      body: `<ul class="targets">${risky
        .map(
          (i) => `<li><strong>${escapeHtml(i.name)}</strong>
          <span>${escapeHtml([i.security.summary, ...i.security.findings].join(" "))}</span></li>`,
        )
        .join("")}</ul>`,
      action: `${verb} anyway`,
    });
    if (!ok) return;
  }
  await change(updating ? "Updating…" : "Installing…", async () => {
    const result = await api("/api/install", {
      skills: items.map((i) => i.skill),
      agents: state.data.agents,
      acceptedReviews: risky.map((i) => i.registryHash),
    });
    state.diff = state.detail = state.file = null;
    const done = result.installed
      ? `${updating ? "Updated" : "Installed"} ${plural(result.installed, "skill")}. `
      : "";
    return result.failed
      ? `${done}${result.failed} failed: ${result.errors[0].stderr || result.errors[0].output}`
      : done;
  });
  if (updating) {
    if (selectedSkill()) await open(state.selected);
    return;
  }
  if (!follow) return;
  // Land on the installed skill, where its agents can be changed.
  const added = state.data.library.find(
    (s) => s.scope === "project" && !s.plugin && s.folder === items[0].name,
  );
  if (!added) return;
  setFilter("project");
  await open(added.id);
  document.querySelector(`[data-key="row:${added.id}"]`)?.scrollIntoView({ block: "nearest" });
}

const syncedSkills = (enabled) =>
  visibleSkills().filter((s) => s.plugin === "claude.ai" && s.enabled !== enabled);

const actions = {
  "synced-off": () => setSynced(syncedSkills(false), false),
  "synced-on": () => setSynced(syncedSkills(true), true),
  close: closeDetail,
  uninstall: () => uninstall([state.selected]),
  "uninstall-selected": () => uninstall([...state.checked]),
  "clear-selection": () => {
    state.checked.clear();
    render();
  },
  "clean-links": cleanLinks,
  "update-all": () =>
    install(
      state.data.skills.filter((s) => s.status === "update"),
      true,
    ),
  "restore-missing": () =>
    install(
      state.data.skills.filter((s) => s.status === "missing"),
      true,
    ),
  update: () => install([recordOf(selectedSkill())], true),
  install: () =>
    install(
      state.data.catalog.filter((c) => c.name === state.selected),
      false,
      true,
    ),
  "install-suggested": () => install(suggestions(), false),
  diff: async () => {
    const id = state.selected;
    setStatus("Comparing versions…", true);
    const diff = await api("/api/changes", { name: selectedSkill().folder });
    setStatus("");
    if (state.selected !== id) return;
    state.diff = diff;
    renderDetail();
  },
};

// ── Events ───────────────────────────────────────────────────

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-file]");
  if (link) {
    event.preventDefault();
    openFile(link.dataset.file).then(() => {
      $("#contents")?.scrollIntoView();
      $("#file")?.focus({ preventScroll: true });
    });
    return;
  }
  const button = event.target.closest("button");
  if (!button) return;
  const { filter, open: id, action, sort, removeCopy: copy } = button.dataset;
  const { uninstall: target, install: name } = button.dataset;
  const run = async () => {
    if (button.dataset.uninstallPlugin) await uninstallPlugin(button.dataset.uninstallPlugin);
    else if (target) await uninstall([target]);
    else if (name)
      await install(
        state.data.catalog.filter((c) => c.name === name),
        false,
      );
    else if (sort) {
      // Biggest first is what people look for in tokens.
      const first = sort === "name" ? 1 : -1;
      state.sort = {
        key: sort,
        direction: state.sort.key === sort ? -state.sort.direction : first,
      };
      render();
    } else if (filter) setFilter(filter);
    else if (id) await open(id);
    else if (copy) await removeCopy(copy);
    else if (action) await actions[action]();
  };
  run().catch((error) => setStatus(error.message));
});

document.addEventListener("change", async (event) => {
  const input = event.target;
  if (input.dataset.check) {
    if (input.checked) state.checked.add(input.dataset.check);
    else state.checked.delete(input.dataset.check);
    renderSelection();
  } else if (input.dataset.synced || input.dataset.plugin) {
    const enabled = input.checked;
    if (state.busy) {
      input.checked = !enabled;
      return;
    }
    const { synced, plugin } = input.dataset;
    if (synced)
      await setSynced(
        state.data.library.filter((s) => s.id === synced),
        enabled,
      );
    else
      await setPlugin(
        state.data.plugins.find((p) => p.id === plugin),
        enabled,
      );
  } else if (input.dataset.agent) {
    if (state.busy) {
      input.checked = !input.checked;
      return;
    }
    const drawer = input.dataset.agent;
    const enabled = input.checked;
    const { id, name } = selectedSkill();
    await change("Saving…", async () => {
      await api("/api/agents", { id, drawer, enabled });
      return `${name} is ${enabled ? "now on" : "off"} for ${labelOf(drawer)}`;
    });
  } else if (input.id === "home-agent") {
    state.agent = input.value;
    render();
  } else if (input.id === "agent") {
    setFilter(input.value);
  } else if (input.id === "file") {
    await openFile(input.value);
  }
});

for (const type of ["pointerover", "focusin"])
  $("#list").addEventListener(type, (event) => {
    if (state.filter === "home")
      highlightSource(event.target.closest?.("[data-source]")?.dataset.source);
  });
$("#list").addEventListener("pointerleave", () => highlightSource());

$("#search").addEventListener("input", (event) => {
  state.query = event.target.value;
  state.checked.clear();
  if (state.data) {
    renderList();
    renderSelection();
  }
});

document.addEventListener("keydown", (event) => {
  if (!state.data) return;
  if (document.querySelector("dialog[open]") || event.ctrlKey || event.metaKey || event.altKey)
    return;
  const typing = event.target.matches("input[type=search], select");
  if (event.key === "Escape") {
    if (event.target.id === "search") event.target.blur();
    else if (state.selected) closeDetail();
    return;
  }
  if (typing) return;
  if (event.key === "/") {
    event.preventDefault();
    if (state.filter === "home") setFilter("all");
    $("#search").focus();
    return;
  }
  const step = { j: 1, k: -1, ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (!step) return;
  const rows = [...document.querySelectorAll(".open")];
  const at = rows.indexOf(document.activeElement);
  // Arrows keep scrolling the page unless a row already has focus.
  if (at < 0 && event.key.startsWith("Arrow")) return;
  event.preventDefault();
  rows[Math.max(0, Math.min(rows.length - 1, at + step))]?.focus();
});
