// Orthographic projection. Each cell has the same footprint and its own elevation.
const point = (x, y, z) => [310 + (x - y) * 42, 127 + (x + y) * 21 - z];
function block(x, y, z, w, d, h, color) {
  const face = (points, opacity) =>
    `<polygon points="${points.map((p) => point(...p).join(",")).join(" ")}" fill="color-mix(in srgb,${color} ${opacity * 100}%,#0a161c)" stroke="color-mix(in srgb,${color} 68%,#132027)" stroke-width="0.8" stroke-linejoin="round"/>`;
  const X = x + w,
    Y = y + d,
    Z = z + h;
  return (
    face(
      [
        [X, y, z],
        [X, Y, z],
        [X, Y, Z],
        [X, y, Z],
      ],
      0.32,
    ) +
    face(
      [
        [x, Y, z],
        [X, Y, z],
        [X, Y, Z],
        [x, Y, Z],
      ],
      0.56,
    ) +
    face(
      [
        [x, y, Z],
        [X, y, Z],
        [X, Y, Z],
        [x, Y, Z],
      ],
      0.95,
    )
  );
}
const stations = [
  ["detect", "Detection", -2, -2, "#5bdccc"],
  ["suggest", "Ranking", 2, -2, "#ebbc70"],
  ["audit", "Integrity", -2, 2, "#afafff"],
  ["context", "Context", 2, 2, "#fb99a1"],
];
export function projectMapSvg(snapshot) {
  const { workspaces, recommended, context, skills } = snapshot;
  const levels = [workspaces.length, recommended.length, skills.length, context.entries.length];
  const grid = Array.from({ length: 13 }, (_, i) =>
    [-1, 1]
      .map(
        (s) =>
          `<path d="M${310 + s * (i - 6) * 42} ${1 + Math.abs(i - 6) * 21}l${s * (6 - Math.abs(i - 6)) * 42} ${(6 - Math.abs(i - 6)) * 21}" />`,
      )
      .join(""),
  ).join("");
  const stationsSvg = stations
    .map(([id, label, x, y, color], index) => {
      let shape =
        block(x - 1.08, y - 1.08, 0, 2.16, 2.16, 9, "#374c55") +
        block(x - 1, y - 1, 10, 2, 2, 3, "#335362");
      if (index === 0) {
        for (let j = 0; j < 3; j++)
          shape += block(x - 0.64 + j * 0.46, y - 0.64, 14, 0.32, 1.3, 17 + j * 10, color);
      } else if (index === 1) {
        for (let j = 0; j < 4; j++)
          shape += block(x - 0.68, y - 0.68, 16 + j * 10, 1.36, 1.36, 5, color);
      } else if (index === 2) {
        for (let a = 0; a < 3; a++)
          for (let b = 0; b < 3; b++)
            shape += block(
              x - 0.76 + a * 0.52,
              y - 0.76 + b * 0.52,
              14,
              0.44,
              0.44,
              10 + [1, 3, 2, 2, 4, 3, 1, 2, 1][a * 3 + b] * 8,
              color,
            );
      } else {
        const data = context.entries.slice(0, 5);
        for (let j = 0; j < 5; j++)
          shape += block(
            x - 0.85 + j * 0.35,
            y - 0.53,
            14,
            0.26,
            1.06,
            5 + (38 * (data[j]?.instructions || 0)) / (data[0]?.instructions || 1),
            color,
          );
      }
      const [tx, ty] = [
        [136, 30],
        [482, 184],
        [138, 184],
        [310, 269],
      ][index];
      return `<g class="station" data-step="${id}" tabindex="0" role="button" aria-label="${label} · ${levels[index]}" aria-pressed="false" style="--accent:${color}"><g class="tower">${shape}</g><text text-anchor="middle" x="${tx}" y="${ty}" fill="${color}">${label} · ${levels[index]}</text></g>`;
    })
    .join("");
  return `<svg viewBox="0 -50 620 335" aria-label="Project analysis stages" role="group">
    <g stroke="#30474f" fill="none" transform="translate(0 0)">${grid}<g transform="rotate(180 310 127)">${grid}</g></g>
    <path d="M310 43 478 127 310 211 142 127Z" fill="none" stroke="#679994" stroke-width="2" stroke-dasharray="4 6"/>
    ${stationsSvg}</svg>`;
}

export function renderMap(snapshot) {
  const { counts } = snapshot;
  document.querySelector("#map").innerHTML = projectMapSvg(snapshot);
  document.querySelector("#health").textContent =
    `${counts.current} current  ·  ${counts.updates} updates  ·  ${counts.issues} issues`;
}

export function selectStage(s, step) {
  const details = document.querySelector("#details");
  details.replaceChildren();
  document
    .querySelectorAll(".station")
    .forEach((el) => el.setAttribute("aria-pressed", String(el.dataset.step === step)));
  const title = document.createElement("h2");
  title.textContent = stations.find(([id]) => id === step)[1];
  details.append(title);
  function line(text) {
    const p = document.createElement("p");
    p.textContent = text;
    details.append(p);
  }
  if (step === "detect") {
    line("Dependencies, configuration and source files are checked per workspace.");
    for (const w of s.workspaces)
      line(
        (w.path === "." ? "Root" : w.path) +
          " · " +
          (w.technologies.join(", ") || (w.isFrontend ? "Web frontend" : "No matching stack")),
      );
    for (const combo of s.combos) line(combo);
  } else if (step === "suggest") {
    line("Direct matches come first. Tooling, extra guidance and migrations stay optional.");
    for (const tier of ["recommended", "optional", "specialized"]) {
      const matches = s.recommended.filter((item) => item.tier === tier);
      if (matches.length)
        line(matches.length + " " + tier + " · " + matches.map((item) => item.name).join(", "));
    }
  } else if (step === "audit") {
    line("Local bundles are compared with the lockfile. Reviews apply to the registry version.");
    line(
      s.counts.pending +
        " reviews pending · " +
        s.skills.filter((i) => i.security.status === "warning").length +
        " warnings",
    );
    for (const issue of s.issues) line(issue);
    if (s.unmatched.length) line("Outside this stack · " + s.unmatched.join(", "));
    if (s.unmanaged.length) line(s.unmanaged.length + " outside the registry");
  } else {
    line(
      `~${s.context.description.toLocaleString()} description tokens · ~${s.context.instructions.toLocaleString()} full instructions (4 characters/token)`,
    );
    for (const names of s.context.overlaps) line("Possible overlap · " + names.join(" / "));
    for (const name of s.context.duplicates) line("Duplicate · " + name);
    for (const e of s.context.entries) {
      const row = document.createElement("div");
      row.className = "meter";
      row.textContent = e.name + " · " + e.instructions.toLocaleString();
      row.style.setProperty(
        "--size",
        (100 * e.instructions) / (s.context.entries[0].instructions || 1) + "%",
      );
      details.append(row);
    }
  }
}
