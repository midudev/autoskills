import { renderMap, selectStage } from "./map.js";
const state = {
  snapshot: null,
  view: "installed",
  metric: "description",
  sort: null,
  direction: 1,
  maxTokens: 1,
  stage: "detect",
  query: "",
  scope: "all",
  kind: "all",
  drawer: "all",
  cursor: 0,
  marked: new Set(),
  detail: null,
  pane: "body",
  pendingDelete: null,
};

const els = {
  projectName: document.querySelector("#project-name"),
  projectPath: document.querySelector("#project-path"),
  installedCount: document.querySelector("#installed-count"),
  suggestedCount: document.querySelector("#suggested-count"),
  search: document.querySelector("#search"),
  drawer: document.querySelector("#drawer"),
  grid: document.querySelector("#grid"),
  empty: document.querySelector("#empty"),
  status: document.querySelector("#status"),
  sheet: document.querySelector("#sheet"),
  sheetTitle: document.querySelector("#sheet-title"),
  sheetMeta: document.querySelector("#sheet-meta"),
  sheetDesc: document.querySelector("#sheet-desc"),
  sheetPath: document.querySelector("#sheet-path"),
  sheetBody: document.querySelector("#sheet-body"),
  sheetSource: document.querySelector("#sheet-source"),
  sheetFiles: document.querySelector("#sheet-files"),
  confirm: document.querySelector("#confirm"),
  confirmCopy: document.querySelector("#confirm-copy"),
  cleanup: document.querySelector(".cleanup"),
  cleanLinks: document.querySelector("#clean-links"),
  installNew: document.querySelector("#install-new"),
  installedFilters: document.querySelector("#installed-filters"),
  suggestedFilters: document.querySelector("#suggested-filters"),
};

let statusTimer;
function setStatus(message) {
  clearTimeout(statusTimer);
  els.status.textContent = message || "";
  if (message && !message.endsWith("…"))
    statusTimer = setTimeout(() => {
      els.status.textContent = "";
    }, 7000);
}

function projectLabel(path) {
  if (!path) return "this project";
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderMarkdown(source) {
  const escaped = escapeHtml(source || "");
  return escaped
    .replace(/^### (.+)$/gm, "<h3>$1</h3>")
    .replace(/^## (.+)$/gm, "<h2>$1</h2>")
    .replace(/^# (.+)$/gm, "<h1>$1</h1>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/^(?:- |\* )(.+)$/gm, "<li>$1</li>")
    .replace(/(<li>.*<\/li>\n?)+/g, (block) => `<ul>${block}</ul>`)
    .replace(/^(?!<h\d|<ul|<li|<p|<\/)(.+)$/gm, "<p>$1</p>");
}

function visibleItems() {
  if (!state.snapshot) return [];
  if (state.view !== "installed") {
    const q = state.query.trim().toLowerCase();
    const items =
      state.view === "catalog"
        ? state.snapshot.catalog
        : state.view === "updates"
          ? state.snapshot.skills.filter((s) => s.status === "update")
          : state.snapshot.recommended;
    return items.filter((item) => {
      if (!q) return true;
      return [item.name, item.skill, item.sources.join(" ")].join(" ").toLowerCase().includes(q);
    });
  }

  const q = state.query.trim().toLowerCase();
  const items = state.snapshot.installed.filter((item) => {
    if (state.scope !== "all" && item.scope !== state.scope) return false;
    if (state.kind === "broken" ? !item.broken : state.kind !== "all" && item.kind !== state.kind)
      return false;
    if (state.drawer !== "all" && `${item.scope}:${item.drawer}` !== state.drawer) return false;
    if (!q) return true;
    return [item.name, item.description, item.path, item.drawer, item.agent]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });
  if (state.sort)
    items.sort(
      (a, b) =>
        state.direction *
        (state.sort === "name"
          ? a.name.localeCompare(b.name)
          : a.tokens[state.metric] - b.tokens[state.metric]),
    );
  return items;
}

function renderDrawerOptions() {
  const current = state.drawer;
  const drawers = (state.snapshot?.drawers || []).filter(
    (d) => state.scope === "all" || d.scope === state.scope,
  );
  els.drawer.innerHTML =
    `<option value="all">All agents</option>` +
    drawers
      .map(
        (drawer) =>
          `<option value="${escapeHtml(drawer.id)}">${escapeHtml(drawer.label)} · ${scopeName(drawer.scope)} (${drawer.count})</option>`,
      )
      .join("");
  els.drawer.value = drawers.some((drawer) => drawer.id === current) ? current : "all";
  state.drawer = els.drawer.value;
}

const number = (value) => value.toLocaleString("en-US");
const scopeName = (scope) => (scope === "project" ? "Project" : "Global");
const scopeDot = (scope) => `<span class="scope ${scope}">${scopeName(scope)}</span>`;

function renderUsage() {
  if (!state.snapshot) return;
  const sums = { project: 0, system: 0 };
  // The inventory lists project entries first, including links into global drawers.
  const counted = new Set();
  state.maxTokens = 1;
  for (const item of state.snapshot.installed) {
    if (item.broken || counted.has(item.contentId)) continue;
    counted.add(item.contentId);
    const value = item.tokens[state.metric];
    sums[item.scope] += value;
    state.maxTokens = Math.max(state.maxTokens, value);
  }
  const total = sums.project + sums.system;
  document.querySelector("#total-tokens").textContent = number(total);
  document.querySelector("#project-tokens").textContent = number(sums.project);
  document.querySelector("#global-tokens").textContent = number(sums.system);
  const scale = document.querySelector(".scale");
  scale.style.setProperty("--project", (total ? (100 * sums.project) / total : 0) + "%");
  scale.classList.toggle("empty-scale", !total);
  document
    .querySelectorAll("[data-metric]")
    .forEach((button) =>
      button.setAttribute("aria-pressed", String(button.dataset.metric === state.metric)),
    );
}

function uninstallButton(item) {
  return `<button type="button" class="btn uninstall" data-uninstall="${item.id}"
    aria-label="Uninstall ${escapeHtml(item.name)} · ${scopeName(item.scope)} · ${escapeHtml(item.agent)}" title="Uninstall · ${escapeHtml(item.path)}">
    <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7"/></svg>
    <span>Uninstall</span></button>`;
}

function tokensHtml(item) {
  const n = item.tokens[state.metric];
  return `<span class="tokens ${item.scope}" title="Estimated tokens · ${state.metric === "description" ? "Description" : "Full file"}">
    <i aria-hidden="true" style="--amount:${(100 * n) / state.maxTokens}%"></i>${item.broken ? "—" : number(n)}</span>`;
}

function cardHtml(item, index) {
  if (state.view === "installed") {
    const record =
      item.scope === "project" && item.drawer === ".agents"
        ? state.snapshot.catalog.find((c) => c.name === projectLabel(item.path))
        : null;
    const link = item.kind === "symlink";
    const note = item.broken
      ? "Broken link"
      : record?.status === "update"
        ? "Update"
        : record?.security.status === "warning"
          ? "Warning"
          : "";
    return `<article class="card installed${state.marked.has(item.id) ? " is-marked" : ""}" data-index="${index}" data-id="${item.id}">
      <button class="identity" data-open="${item.id}" title="${escapeHtml(item.path)}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h4"/></svg>
        <span>${escapeHtml(item.name)}${link ? '<small title="Symbolic link"> ↗</small>' : ""}</span>
        ${note ? `<small class="note">${note}</small>` : ""}
      </button>
      ${scopeDot(item.scope)}
      <span class="agent" title="${escapeHtml(item.drawer)}">${escapeHtml(item.agent)}</span>
      ${tokensHtml(item)}
      ${uninstallButton(item)}
    </article>`;
  }
  const action = { available: "Install", update: "Update", missing: "Repair" }[item.status];
  const local = state.snapshot.installed.find(
    (s) => s.scope === "project" && s.drawer === ".agents" && projectLabel(s.path) === item.name,
  );
  const evidence = [...item.reasons, ...item.workspaces.filter((w) => w !== ".")].join(" · ");
  const review = item.security.status;
  return `<article class="card registry" data-index="${index}">
    <details>
      <summary><strong>${escapeHtml(item.name)}</strong>
        <span class="review ${review}">${review === "ok" ? "" : "Review " + review}</span>
        <small>${escapeHtml(evidence || item.source)}</small>
      </summary>
      <div class="more">
        <p>${escapeHtml(item.source)} @ ${escapeHtml(item.commit.slice(0, 10))} · Review ${review}</p>
        <p>${escapeHtml([item.security.summary, ...item.security.findings].join(" "))}</p>
        ${item.agents.length ? `<p>Agents · ${escapeHtml(item.agents.join(", "))}</p>` : ""}
        ${item.allowedTools ? `<p>Local tools · ${escapeHtml(item.allowedTools)}</p>` : ""}
        ${item.networkHints.length ? `<p>Possible external commands · ${escapeHtml(item.networkHints.join(", "))}</p>` : ""}
        ${item.scripts.length ? `<p>Scripts · ${escapeHtml(item.scripts.join(", "))}</p>` : ""}
        ${item.localHash ? `<p>Local bundle · ${item.managed && item.lockedHash === item.localHash ? "matches lock" : "unverified"}</p>` : ""}
      </div>
    </details>
    <span class="tier">${item.tier}</span>
    <span class="state ${item.status}">${item.status}</span>
    ${local ? tokensHtml(local) : "<span></span>"}
    <div class="actions">
      ${item.status === "update" ? `<button class="btn" data-diff="${escapeHtml(item.name)}">View diff</button>` : ""}
      ${action ? `<button class="btn primary" data-install="${escapeHtml(item.skill)}">${action}</button>` : ""}
      ${local ? uninstallButton(local) : ""}
    </div>
  </article>`;
}

function recommendedNew() {
  return visibleItems().filter(
    (s) =>
      s.status === "available" &&
      s.tier === "recommended" &&
      ["ok", "info"].includes(s.security.status),
  );
}

const linkCount = (n) => `${n} broken link${n === 1 ? "" : "s"}`;

function renderCleanup(items) {
  const broken = state.view === "installed" ? items.filter((item) => item.broken) : [];
  els.cleanup.hidden = broken.length === 0;
  if (!broken.length) return;
  const project = broken.filter((item) => item.scope === "project").length;
  const global = broken.length - project;
  document.querySelector("#broken-count").textContent = linkCount(broken.length);
  document.querySelector("#broken-scopes").textContent =
    project && global ? `${project} project · ${global} global` : scopeName(broken[0].scope);
  els.cleanLinks.onclick = () => askDelete(broken.map((item) => item.id));
}

function renderGrid() {
  const items = visibleItems();
  renderCleanup(items);
  document.querySelector("#columns").hidden = state.view !== "installed";
  for (const button of document.querySelectorAll("[data-sort]")) {
    button.dataset.order =
      button.dataset.sort !== state.sort ? "" : state.direction > 0 ? "↑" : "↓";
    const direction = button.dataset.order
      ? state.direction > 0
        ? "ascending"
        : "descending"
      : "";
    button.setAttribute(
      "aria-label",
      ["Sort by " + button.textContent, direction].filter(Boolean).join(", "),
    );
  }
  if (state.cursor >= items.length) state.cursor = Math.max(0, items.length - 1);
  els.grid.innerHTML = items.map((item, index) => cardHtml(item, index)).join("");
  els.empty.classList.toggle("is-hidden", items.length > 0);
  const cards = [...els.grid.querySelectorAll(".card")];
  cards.forEach((card, index) =>
    card.classList.toggle("is-active", index === state.cursor && state.keyboard),
  );
  els.installedCount.textContent = String(state.snapshot?.installed.length || 0);
  document.querySelector("#catalog-count").textContent = state.snapshot?.catalog.length || 0;
  document.querySelector("#updates-count").textContent = state.snapshot?.counts.updates || 0;
  const newCount = state.view === "suggested" ? recommendedNew().length : 0;
  els.suggestedCount.textContent = String(state.snapshot?.recommended.length || 0);
  els.installNew.hidden = newCount === 0;
  els.installNew.textContent =
    newCount > 0
      ? `Install ${newCount} reviewed recommendation${newCount === 1 ? "" : "s"}`
      : "No new reviewed recommendations";
}

function setView(view) {
  state.view = view;
  state.keyboard = false;
  state.marked.clear();
  state.cursor = 0;
  document.querySelectorAll(".tab").forEach((tab) => {
    const active = tab.dataset.view === view;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-pressed", String(active));
  });
  els.installedFilters.classList.toggle("is-hidden", view !== "installed");
  els.suggestedFilters.classList.toggle("is-hidden", view !== "suggested");
  renderGrid();
}

async function loadSnapshot() {
  setStatus("Reading local drawers…");
  const res = await fetch("/api/snapshot");
  if (!res.ok) throw new Error("Could not read installed skills");
  state.snapshot = await res.json();
  els.projectName.textContent = projectLabel(state.snapshot.projectDir);
  els.projectPath.textContent = state.snapshot.projectDir;
  els.projectName.title = state.snapshot.projectDir;
  renderUsage();
  renderDrawerOptions();
  renderMap(state.snapshot);
  selectStage(state.snapshot, state.stage);
  setView(state.view);
  setStatus("");
}

function closeSheet() {
  els.sheet.close();
  state.detail = null;
}

function showPane(pane) {
  state.pane = pane;
  document.querySelectorAll(".sheet-tabs .chip").forEach((chip) => {
    chip.classList.toggle("is-active", chip.dataset.pane === pane);
  });
  els.sheetBody.classList.toggle("is-hidden", pane !== "body");
  els.sheetSource.classList.toggle("is-hidden", pane !== "source");
  els.sheetFiles.classList.toggle("is-hidden", pane !== "files");
}

async function openDetail(id) {
  const res = await fetch(`/api/skills/${encodeURIComponent(id)}`);
  if (!res.ok) {
    setStatus("Could not open that skill.");
    return;
  }
  const detail = await res.json();
  state.detail = detail;
  els.sheetTitle.textContent = detail.name;
  els.sheetMeta.textContent = `${scopeName(detail.scope)} · ${detail.drawer} · ${detail.kind}`;
  const record =
    detail.scope === "project" && detail.drawer === ".agents"
      ? state.snapshot.catalog.find((c) => c.name === projectLabel(detail.path))
      : null;
  document.querySelector("#sheet-usage").textContent =
    `${number(detail.tokens.description)} description tokens · ${number(detail.tokens.instructions)} full file tokens` +
    (record ? ` · ${record.status} · Registry review ${record.security.status}` : "");
  els.sheetDesc.textContent = detail.description || "No description in frontmatter.";
  els.sheetPath.textContent = detail.path;
  els.sheetBody.innerHTML = renderMarkdown(detail.body || "_Empty skill body._");
  els.sheetSource.textContent = detail.body || "";
  els.sheetFiles.innerHTML = (detail.files || [])
    .map(
      (file) =>
        `<li><button type="button" data-file="${escapeHtml(file)}">${escapeHtml(file)}</button></li>`,
    )
    .join("");
  showPane("body");
  els.sheet.showModal();
  document.querySelector("#sheet-close").focus();
}

function closeConfirm() {
  els.confirm.close();
  state.pendingDelete = null;
}

function askDelete(ids) {
  if (!ids.length) return;
  const selected = state.snapshot.installed.filter((item) => ids.includes(item.id));
  if (!selected.length) return;
  const cleanup = selected.every((item) => item.broken && item.kind === "symlink");
  state.pendingDelete = { ids: selected.map((item) => item.id), cleanup };
  document.querySelector("#confirm-ok").textContent = cleanup
    ? selected.length === 1
      ? "Remove link"
      : "Remove links"
    : "Uninstall";
  document.querySelector("#confirm-title").textContent = cleanup
    ? `Remove ${linkCount(selected.length)}?`
    : selected.length === 1
      ? `Uninstall ${selected[0].name}?`
      : `Uninstall ${selected.length} skills?`;
  els.confirmCopy.innerHTML = cleanup
    ? `<p>Only links that are still broken will be removed. Skill files stay in place.</p>
        <ul class="link-list" tabindex="0" aria-label="Links to remove">${selected
          .map(
            (item) =>
              `<li>${scopeDot(item.scope)}<code>${escapeHtml(item.path).replaceAll(/[/\\]/g, "$&<wbr>")}</code></li>`,
          )
          .join("")}</ul>`
    : selected
        .map(
          (item) => `<div class="target">${scopeDot(item.scope)}
    · ${escapeHtml(item.agent)}<code>${escapeHtml(item.path)}</code>
    <p>${
      item.kind === "symlink"
        ? "Only this link will be removed. The original files stay in place."
        : item.scope === "system"
          ? "Removes this global skill from disk for all projects."
          : item.drawer === ".agents"
            ? "Removes the project skill and its managed agent links or copies."
            : "Removes this project installation from disk."
    }</p></div>`,
        )
        .join("") + "<p>This cannot be undone.</p>";
  els.confirm.showModal();
  document.querySelector("#confirm-cancel").focus();
}

async function confirmDelete() {
  if (!state.pendingDelete) return;
  const { ids, cleanup } = state.pendingDelete;
  closeConfirm();
  setStatus(cleanup ? "Cleaning up links…" : "Uninstalling…");
  const res = await fetch(cleanup ? "/api/clean-broken-links" : "/api/remove", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  const result = await res.json();
  if (!res.ok) {
    setStatus(result.error || "Delete failed");
    return;
  }
  state.marked.clear();
  closeSheet();
  await loadSnapshot();
  const failed = result.errors?.length || 0;
  if (cleanup) {
    if (state.kind === "broken" && !visibleItems().length) {
      state.kind = "all";
      document.querySelector("#kind").value = "all";
      renderGrid();
    }
    const skipped = failed ? ` · ${failed} skipped · ${result.errors[0].error}` : "";
    setStatus(`Removed ${linkCount(result.removed.length)}${skipped}`);
    return;
  }
  setStatus(
    failed
      ? `Removed ${result.removed.length}, ${failed} failed · ${result.errors[0]?.error}`
      : `Removed ${result.removed.length} skill${result.removed.length === 1 ? "" : "s"}`,
  );
}

async function installSkills(skills) {
  if (!skills.length) return;
  setStatus(`Installing ${skills.length} skill${skills.length === 1 ? "" : "s"}…`);
  const notices = state.snapshot.catalog.filter(
    (c) => skills.includes(c.skill) && ["warning", "pending"].includes(c.security.status),
  );
  if (
    notices.length &&
    !window.confirm(
      notices
        .map((c) => c.name + " · " + [c.security.summary, ...c.security.findings].join(" "))
        .join("\n") + "\nContinue?",
    )
  )
    return setStatus("Cancelled");
  const res = await fetch("/api/install", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      skills,
      agents: state.snapshot?.agents || [],
      acceptedReviews: notices.map((item) => item.registryHash),
    }),
  });
  const result = await res.json();
  if (!res.ok) {
    setStatus(result.error || "Install failed");
    return;
  }
  await loadSnapshot();
  setStatus(
    result.failed
      ? `Installed ${result.installed}, ${result.failed} failed · ${result.errors[0]?.stderr}`
      : `Installed ${result.installed} skill${result.installed === 1 ? "" : "s"}`,
  );
}

function currentId() {
  const items = visibleItems();
  const item = items[state.cursor];
  if (!item) return null;
  return item.id;
}

async function showDiff(name) {
  const dialog = document.querySelector(".diff-dialog");
  document.querySelector("#diff-title").textContent = name;
  const body = document.querySelector("#diff-body");
  body.textContent = "Comparing verified bundles…";
  dialog.showModal();
  try {
    const response = await fetch("/api/changes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const files = await response.json();
    if (!response.ok) throw new Error(files.error);
    body.innerHTML = files
      .map(
        (f) =>
          `<h3>${escapeHtml(f.file)} · ${f.change}</h3><pre>${(f.lines || []).map((line) => `<span class="${line.startsWith("+") ? "plus" : "minus"}">${escapeHtml(line)}</span>`).join("\n")}</pre>${f.truncated ? "Preview limited" : ""}`,
      )
      .join("");
  } catch (err) {
    body.textContent = err.message;
  }
}

function bind() {
  document.querySelector("#open-map").onclick = () =>
    document.querySelector("#analysis").showModal();
  for (const button of document.querySelectorAll("[data-metric]")) {
    button.onclick = () => {
      state.metric = button.dataset.metric;
      renderUsage();
      renderGrid();
    };
  }
  for (const button of document.querySelectorAll("[data-sort]")) {
    button.onclick = () => {
      const field = button.dataset.sort;
      state.direction = field === state.sort ? -state.direction : field === "tokens" ? -1 : 1;
      state.sort = field;
      state.cursor = 0;
      renderGrid();
    };
  }
  const map = document.querySelector("#map");
  function activate(event) {
    const step = event.target.closest("[data-step]")?.dataset.step;
    if (!step) return;
    event.preventDefault();
    state.stage = step;
    selectStage(state.snapshot, step);
  }
  map.addEventListener("click", activate);
  map.addEventListener("keydown", (event) => {
    if (["Enter", " "].includes(event.key)) activate(event);
  });

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => setView(tab.dataset.view));
  });

  els.search.addEventListener("input", () => {
    state.query = els.search.value;
    state.cursor = 0;
    renderGrid();
  });

  document.querySelectorAll("input[name=scope]").forEach((input) => {
    input.addEventListener("change", () => {
      if (input.checked) {
        state.scope = input.value;
        renderDrawerOptions();
        state.cursor = 0;
        renderGrid();
      }
    });
  });

  document.querySelector("#kind").onchange = (event) => {
    state.kind = event.target.value;
    state.cursor = 0;
    renderGrid();
  };

  els.drawer.addEventListener("change", () => {
    state.drawer = els.drawer.value;
    state.cursor = 0;
    renderGrid();
  });

  els.grid.addEventListener("click", (event) => {
    const uninstall = event.target.closest("[data-uninstall]");
    if (uninstall) return askDelete([uninstall.dataset.uninstall]);
    const diff = event.target.closest("[data-diff]");
    if (diff) return showDiff(diff.dataset.diff);
    if (event.target.closest("details")) return;
    const install = event.target.closest("[data-install]");
    if (install) {
      event.preventDefault();
      installSkills([install.dataset.install]).catch((err) => setStatus(err.message));
      return;
    }
    const card = event.target.closest(".card");
    if (!card) return;
    state.cursor = Number(card.dataset.index);
    if (state.view === "installed") openDetail(card.dataset.id);
  });

  els.installNew.addEventListener("click", () => {
    const skills = recommendedNew().map((item) => item.skill);
    installSkills(skills).catch((err) => setStatus(err.message));
  });

  document.querySelector("#sheet-close").addEventListener("click", closeSheet);
  document.querySelector("#sheet-delete").addEventListener("click", () => {
    if (state.detail) askDelete([state.detail.id]);
  });
  document.querySelectorAll(".sheet-tabs .chip").forEach((chip) => {
    chip.addEventListener("click", () => showPane(chip.dataset.pane));
  });
  els.sheetFiles.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-file]");
    if (!button || !state.detail) return;
    const res = await fetch(
      `/api/skills/${encodeURIComponent(state.detail.id)}/file?path=${encodeURIComponent(button.dataset.file)}`,
    );
    if (!res.ok) return;
    const file = await res.json();
    els.sheetSource.textContent = file.content;
    showPane("source");
  });

  document.querySelector("#confirm-cancel").addEventListener("click", closeConfirm);
  document
    .querySelector("#confirm-ok")
    .addEventListener("click", () => confirmDelete().catch((err) => setStatus(err.message)));
  els.sheet.addEventListener("click", (event) => {
    if (event.target === els.sheet) closeSheet();
  });
  els.confirm.addEventListener("click", (event) => {
    if (event.target === els.confirm) closeConfirm();
  });

  document.addEventListener("keydown", (event) => {
    if (
      document.querySelector("dialog[open], :popover-open") ||
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    const typing =
      event.target === els.search ||
      event.target.tagName === "INPUT" ||
      event.target.tagName === "SELECT";
    if (event.key === "Escape" && typing) els.search.blur();
    if (event.target.closest("button,summary") && event.key === "Enter") return;
    if (event.key === "/" && !typing) {
      event.preventDefault();
      els.search.focus();
      return;
    }
    if (typing) return;
    if (["x", "d"].includes(event.key)) {
      const row = event.target.closest(".installed");
      if (row) state.cursor = Number(row.dataset.index);
    }
    if (event.key === "1") setView("installed");
    if (event.key === "2") setView("suggested");
    if (event.key === "3") setView("updates");
    if (event.key === "4") setView("catalog");
    if (event.key === "j" || event.key === "k") {
      event.target.closest("button,summary")?.blur();
      const rows = els.grid.querySelectorAll(".card");
      if (!rows.length) return;
      rows[state.cursor]?.classList.remove("is-active");
      state.keyboard = true;
      state.cursor = Math.max(
        0,
        Math.min(rows.length - 1, state.cursor + (event.key === "j" ? 1 : -1)),
      );
      rows[state.cursor].classList.add("is-active");
      rows[state.cursor].scrollIntoView({ block: "nearest" });
    }
    if (event.key === "Enter" && state.view === "installed") {
      const id = currentId();
      if (id) openDetail(id);
    }
    if (event.key === "x" && state.view === "installed") {
      const id = currentId();
      if (!id) return;
      if (state.marked.has(id)) state.marked.delete(id);
      else state.marked.add(id);
      renderGrid();
    }
    if (event.key === "d" && state.view === "installed") {
      const ids = state.marked.size
        ? visibleItems()
            .map((s) => s.id)
            .filter((id) => state.marked.has(id))
        : currentId()
          ? [currentId()]
          : [];
      askDelete(ids);
    }
  });
}

bind();
loadSnapshot().catch((err) => setStatus(err.message));
