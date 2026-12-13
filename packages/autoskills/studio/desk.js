import { renderMap, selectStage } from "./map.js";
const state = {
  snapshot: null,
  view: "suggested",
  stage: "detect",
  query: "",
  scope: "all",
  kind: "all",
  drawer: "all",
  cursor: 0,
  marked: new Set(),
  detail: null,
  pane: "body",
  pendingDeleteIds: [],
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
  installNew: document.querySelector("#install-new"),
  installedFilters: document.querySelector("#installed-filters"),
  suggestedFilters: document.querySelector("#suggested-filters"),
};

function setStatus(message) {
  els.status.textContent = message || "";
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
  return state.snapshot.installed.filter((item) => {
    if (state.scope !== "all" && item.scope !== state.scope) return false;
    if (state.kind !== "all" && item.kind !== state.kind) return false;
    if (state.drawer !== "all" && `${item.scope}:${item.drawer}` !== state.drawer) return false;
    if (!q) return true;
    return [item.name, item.description, item.path, item.drawer, item.agent]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });
}

function renderDrawerOptions() {
  const current = state.drawer;
  const drawers = state.snapshot?.drawers || [];
  els.drawer.innerHTML =
    `<option value="all">Every drawer</option>` +
    drawers
      .map(
        (drawer) =>
          `<option value="${escapeHtml(drawer.id)}">${escapeHtml(drawer.label)} · ${drawer.scope} (${drawer.count})</option>`,
      )
      .join("");
  els.drawer.value = drawers.some((drawer) => drawer.id === current) ? current : "all";
  state.drawer = els.drawer.value;
}

function cardHtml(item, index) {
  if (state.view !== "installed") {
    const action = { available: "Install", update: "Update", missing: "Repair" }[item.status];
    const review = item.security.status;
    const evidence = [...item.reasons, ...item.workspaces.filter((w) => w !== ".")].join(" · ");
    return `
    <article class="card" data-index="${index}" tabindex="0">
      <div class="card-top"><span>${escapeHtml(item.tier)}</span><span>${item.status}</span></div>
      <h3>${escapeHtml(item.name)}</h3>
      <p class="desc">${escapeHtml(evidence || item.source)}</p>
      <div class="stamps">
        <span class="stamp ${review === "ok" ? "project" : "warn"}">Review ${review}</span>
        ${item.scripts.length ? `<span class="stamp">${item.scripts.length} scripts</span>` : ""}
        ${item.agents.map((agent) => `<span class="stamp">${escapeHtml(agent)}</span>`).join("")}
      </div>
      <details><summary>Source &amp; review</summary>
        <p>${escapeHtml(item.source)} @ ${escapeHtml(item.commit.slice(0, 10))}</p>
        <p>${escapeHtml([item.security.summary, ...item.security.findings].join(" "))}</p>
        ${item.allowedTools ? `<p>Local tools · ${escapeHtml(item.allowedTools)}</p>` : ""}
        ${item.networkHints.length ? `<p>Possible external commands · ${escapeHtml(item.networkHints.join(", "))}</p>` : ""}
        ${item.scripts.map((file) => `<div>${escapeHtml(file)}</div>`).join("")}
        ${item.localHash ? `<p>Local bundle · ${item.managed && item.lockedHash === item.localHash ? "matches lock" : "unverified"}</p>` : ""}
      </details>
      <div class="actions">
        ${action ? `<button class="btn primary" data-install="${escapeHtml(item.skill)}">${action}</button>` : ""}
        ${item.status === "update" ? `<button class="btn" data-diff="${escapeHtml(item.name)}">View diff</button>` : ""}
      </div>
    </article>`;
  }
  const record =
    item.scope === "project"
      ? state.snapshot.catalog.find((c) => c.name === projectLabel(item.path))
      : null;
  return `
    <article class="card${state.marked.has(item.id) ? " is-marked" : ""}" data-index="${index}" data-id="${escapeHtml(item.id)}" tabindex="0">
      <div class="card-top">
        <span>${escapeHtml(item.drawer)}</span>
        <span>${escapeHtml(item.kind)}</span>
      </div>
      <h3>${escapeHtml(item.name)}</h3>
      <p class="desc">${escapeHtml(item.description || "No description in frontmatter.")}</p>
      <div class="stamps">
        <span class="stamp ${item.scope}">${item.scope}</span>
        <span class="stamp">${escapeHtml(item.agent)}</span>
        ${record ? `<span class="stamp project">${record.status}</span><span class="stamp">Registry · ${record.security.status}</span>` : ""}
        ${item.broken ? `<span class="stamp warn">broken link</span>` : ""}
      </div>
    </article>
  `;
}

function recommendedNew() {
  return visibleItems().filter(
    (s) =>
      s.status === "available" &&
      s.tier === "recommended" &&
      ["ok", "info"].includes(s.security.status),
  );
}

function renderGrid() {
  const items = visibleItems();
  if (state.cursor >= items.length) state.cursor = Math.max(0, items.length - 1);
  els.grid.innerHTML = items.map((item, index) => cardHtml(item, index)).join("");
  els.empty.classList.toggle("is-hidden", items.length > 0);
  const cards = [...els.grid.querySelectorAll(".card")];
  cards.forEach((card, index) => card.classList.toggle("is-active", index === state.cursor));
  els.installedCount.textContent = String(state.snapshot?.installed.length || 0);
  document.querySelector("#catalog-count").textContent = state.snapshot?.catalog.length || 0;
  document.querySelector("#updates-count").textContent = state.snapshot?.counts.updates || 0;
  const newCount = recommendedNew().length;
  els.suggestedCount.textContent = String(state.snapshot?.recommended.length || 0);
  els.installNew.disabled = newCount === 0;
  els.installNew.textContent =
    newCount > 0
      ? `Install ${newCount} reviewed recommendation${newCount === 1 ? "" : "s"}`
      : "No new reviewed recommendations";
}

function setView(view) {
  state.view = view;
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
  renderDrawerOptions();
  renderMap(state.snapshot);
  selectStage(state.snapshot, state.stage);
  setView(state.view);
  setStatus(
    `${state.snapshot.context.entries.length} project skills · ${state.snapshot.recommended.length} suggested for this stack`,
  );
}

function closeSheet() {
  els.sheet.hidden = true;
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
  els.sheetMeta.textContent = `${detail.scope} · ${detail.drawer} · ${detail.kind}`;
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
  els.sheet.hidden = false;
  document.querySelector("#sheet-close").focus();
}

function closeConfirm() {
  els.confirm.hidden = true;
  state.pendingDeleteIds = [];
}

function askDelete(ids) {
  if (!ids.length) return;
  state.pendingDeleteIds = ids;
  els.confirmCopy.textContent = `This permanently removes ${ids.length} skill${ids.length === 1 ? "" : "s"} from disk. There is no undo.`;
  els.confirm.hidden = false;
  document.querySelector("#confirm-ok").focus();
}

async function confirmDelete() {
  const ids = state.pendingDeleteIds;
  closeConfirm();
  if (!ids.length) return;
  setStatus("Deleting…");
  const res = await fetch("/api/remove", {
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
  return state.view === "suggested" ? item.skill : item.id;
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
        state.cursor = 0;
        renderGrid();
      }
    });
  });

  document.querySelectorAll("input[name=kind]").forEach((input) => {
    input.addEventListener("change", () => {
      if (input.checked) {
        state.kind = input.value;
        state.cursor = 0;
        renderGrid();
      }
    });
  });

  els.drawer.addEventListener("change", () => {
    state.drawer = els.drawer.value;
    state.cursor = 0;
    renderGrid();
  });

  els.grid.addEventListener("click", (event) => {
    const diff = event.target.closest("[data-diff]");
    if (diff) return showDiff(diff.dataset.diff);
    if (event.target.closest("details")) return;
    const install = event.target.closest("[data-install]");
    if (install) {
      event.preventDefault();
      installSkills([install.dataset.install]);
      return;
    }
    const card = event.target.closest(".card");
    if (!card) return;
    state.cursor = Number(card.dataset.index);
    renderGrid();
    if (state.view === "installed") openDetail(card.dataset.id);
  });

  els.installNew.addEventListener("click", () => {
    const skills = recommendedNew().map((item) => item.skill);
    installSkills(skills);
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
  document.querySelector("#confirm-ok").addEventListener("click", confirmDelete);
  els.sheet.addEventListener("click", (event) => {
    if (event.target === els.sheet) closeSheet();
  });
  els.confirm.addEventListener("click", (event) => {
    if (event.target === els.confirm) closeConfirm();
  });

  document.addEventListener("keydown", (event) => {
    if (document.querySelector(".diff-dialog").open || event.defaultPrevented) return;
    const typing =
      event.target === els.search ||
      event.target.tagName === "INPUT" ||
      event.target.tagName === "SELECT";
    if (event.key === "Escape") {
      if (!els.confirm.hidden) closeConfirm();
      else if (!els.sheet.hidden) closeSheet();
      else if (typing) els.search.blur();
      return;
    }
    if (!els.sheet.hidden || !els.confirm.hidden || event.target.closest("button,summary")) return;
    if (event.key === "/" && !typing) {
      event.preventDefault();
      els.search.focus();
      return;
    }
    if (typing) return;
    if (event.key === "1") setView("installed");
    if (event.key === "2") setView("suggested");
    if (event.key === "3") setView("updates");
    if (event.key === "4") setView("catalog");
    if (event.key === "j") {
      state.cursor = Math.min(visibleItems().length - 1, state.cursor + 1);
      renderGrid();
    }
    if (event.key === "k") {
      state.cursor = Math.max(0, state.cursor - 1);
      renderGrid();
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
      const ids = state.marked.size ? [...state.marked] : currentId() ? [currentId()] : [];
      askDelete(ids);
    }
  });
}

bind();
loadSnapshot().catch((err) => setStatus(err.message));
