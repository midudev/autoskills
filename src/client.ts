// One module for the single-page site. Keep the registry links and commands
// available in the server HTML when the browser has JavaScript disabled.
setupRegistry();
setupCommands();
setupCopy();
setupMap();
setupTerminal();
setupSponsors();

function setupRegistry() {
  const input = document.querySelector<HTMLInputElement>("#query")!;
  const select = document.querySelector<HTMLSelectElement>("#review")!;
  const more = document.getElementById("more")!;
  const reset = document.getElementById("reset")!;
  const list = document.getElementById("skills")!;
  const rows = [...list.children] as HTMLElement[];
  const empty = document.getElementById("empty")!;
  const matches = document.getElementById("matches")!;
  const limit = 8;
  // All links remain usable without JavaScript. Only build the search index
  // once the visitor actually starts filtering the registry.
  const text = new Map<HTMLElement, string>();
  let techIds: Map<string, string> | undefined;
  function technologyFor(query: string) {
    if (!query) return;
    techIds ??= new Map(
      [...document.querySelectorAll<HTMLButtonElement>(".tech-list button")].map(
        (button) => [button.dataset.tech!.toLowerCase(), button.dataset.id!] as const,
      ),
    );
    return techIds.get(query);
  }
  function searchText(row: HTMLElement) {
    const cached = text.get(row);
    if (cached !== undefined) return cached;
    const value = [
      row.firstElementChild?.textContent,
      row.children[1]?.textContent,
      row.dataset.aliases,
    ]
      .join(" ")
      .toLowerCase();
    text.set(row, value);
    return value;
  }
  function filter(expanded = false) {
    const query = input.value.toLowerCase().trim();
    const technology = technologyFor(query);
    const words = query.split(/\s+/);
    const review = select.value;
    let count = 0;
    for (const row of rows) {
      const match =
        (!review || review === row.dataset.state) &&
        (!query ||
          (technology
            ? row.dataset.aliases!.split(" ").includes(technology)
            : words.every((word) => searchText(row).includes(word))));
      if (match) count++;
      const hide = !match || (!expanded && count > limit);
      if (row.hidden !== hide) row.hidden = hide;
    }
    reset.hidden = !input.value && !review;
    more.hidden = count <= limit;
    more.textContent = expanded ? "Show fewer ↑" : "Show all " + count + " skills ↓";
    more.setAttribute("aria-expanded", String(expanded));
    empty.hidden = count !== 0;
    const total = count + (count === 1 ? " skill" : " skills");
    matches.textContent = expanded || count <= limit ? total : `Showing ${limit} of ${total}`;
  }
  input.addEventListener("input", () => filter());
  select.addEventListener("change", () => filter());
  more.addEventListener("click", () => {
    const expand = more.getAttribute("aria-expanded") !== "true";
    filter(expand);
    if (expand) {
      const visible = list.querySelectorAll<HTMLLIElement>(":scope > li:not([hidden])");
      visible[limit]?.querySelector("a")?.focus();
    } else {
      input.focus();
    }
  });
  function findTechnology(value: string) {
    input.value = value;
    select.value = "";
    filter();
    document.getElementById("registry")!.scrollIntoView();
    input.focus({ preventScroll: true });
  }
  reset.addEventListener("click", () => findTechnology(""));
  document.getElementById("registry")!.addEventListener("click", (event) => {
    const button =
      event.target instanceof Element && event.target.closest<HTMLButtonElement>("[data-tech]");
    if (button) findTechnology(button.dataset.tech!);
  });
  filter();
}

function setupCopy() {
  const feedback = document.getElementById("copy-feedback")!;
  let timer: ReturnType<typeof setTimeout>;
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
    button.addEventListener("click", async () => {
      clearTimeout(timer);
      document.querySelector(".copied")?.classList.remove("copied");
      try {
        await navigator.clipboard.writeText(button.dataset.copy!);
        feedback.textContent = "Command copied";
        button.classList.add("copied");
      } catch {
        const range = document.createRange();
        range.selectNodeContents(button.querySelector("code")!);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        feedback.textContent = "Command selected. Copy it manually.";
      }
      timer = setTimeout(() => {
        feedback.textContent = "";
        button.classList.remove("copied");
      }, 2000);
    });
  }
}

function setupCommands() {
  const preview = document.querySelector<HTMLDetailsElement>("#preview");
  if (preview) {
    if (location.hash === "#preview") preview.open = true;
    document.querySelector('a[href="#preview"]')?.addEventListener("click", () => {
      preview.open = true;
    });
  }
  const filters = document.querySelectorAll<HTMLButtonElement>("[data-group]");
  function display(index: string) {
    for (const button of filters)
      button.setAttribute("aria-pressed", String(button.dataset.group === index));
    for (const list of document.querySelectorAll<HTMLElement>("[data-commands]"))
      list.hidden = list.dataset.commands !== index;
  }
  for (const button of filters)
    button.addEventListener("click", () => display(button.dataset.group!));
  display("0");
  document.getElementById("commands")?.classList.add("interactive");
}

function setupMap() {
  const stations = document.querySelectorAll<SVGGElement>(".demo .station");
  function select(station: SVGGElement) {
    for (const other of stations) other.setAttribute("aria-pressed", String(other === station));
    for (const panel of document.querySelectorAll<HTMLElement>(".demo [data-panel]")) {
      panel.hidden = panel.dataset.panel !== station.dataset.step;
    }
  }
  for (const station of stations) {
    station.addEventListener("click", () => select(station));
    station.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        select(station);
      }
    });
  }
  select(stations[0]);
}

function setupTerminal() {
  const output = document.getElementById("output")!;
  const replay = document.getElementById("replay")!;
  output.querySelectorAll<HTMLElement>("p, h3").forEach((line, i) => {
    line.style.setProperty("--delay", i * 85 + 650 + "ms");
  });
  const buttons = document.querySelectorAll<HTMLButtonElement>(".views button");
  for (const button of buttons) {
    button.addEventListener("click", () => {
      for (const other of buttons) {
        other.setAttribute("aria-pressed", String(button === other));
        document.getElementById(other.getAttribute("aria-controls")!)!.hidden = button !== other;
      }
      replay.hidden = output.hidden;
      output.parentElement!.scrollTop = 0;
    });
  }
  replay.addEventListener("click", () => {
    output.parentElement!.scrollTop = 0;
    output.hidden = true;
    // Flush the hidden state so the CSS sequence restarts.
    void output.offsetHeight;
    output.hidden = false;
  });
}

function setupSponsors() {
  document.querySelectorAll<HTMLElement>(".sponsor-avatar").forEach((avatar, index) => {
    avatar.style.setProperty("--i", String(index));
  });
}
