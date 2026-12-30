const find = selector => document.querySelector(selector);
const root = document.documentElement;
find("select").onchange = event => location.assign(event.target.value + location.hash);
find(".theme").onclick = () => {
  root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
  try {
    localStorage.coveTheme = root.dataset.theme;
  } catch {}
};

let timer;
document.querySelectorAll(".copy").forEach(button => {
  button.onclick = async () => {
    const text = button.classList.contains("page")
      ? find("#markdown").content.textContent
      : button.closest(".code").querySelector("code").textContent;
    const status = find('[role="status"]');
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = document.body.dataset.done;
    } catch {
      status.textContent = document.body.dataset.failed;
    }
    clearTimeout(timer);
    timer = setTimeout(() => (status.textContent = ""), 1800);
  };
});

const nav = find("nav");
function revealCurrent(container) {
  const active = container.querySelector('[aria-current="page"]');
  if (active.offsetTop + active.offsetHeight > container.clientHeight)
    container.scrollTop = active.offsetTop - container.clientHeight / 2;
}
revealCurrent(nav);
const drawer = find("#drawer");
drawer.append(nav.cloneNode(true));
find(".menu").onclick = () => {
  drawer.showModal();
  revealCurrent(drawer.querySelector("nav"));
};
document.querySelectorAll("dialog").forEach(dialog => {
  dialog.querySelector("button.close").onclick = () => dialog.close();
  dialog.onclick = e => {
    if (e.target === dialog) dialog.close();
  };
});

const outline = [...document.querySelectorAll(".outline a")];
const headings = [...document.querySelectorAll("article h2")];
function trackSection() {
  let index = headings.findLastIndex(h => h.getBoundingClientRect().top <= 130);
  if (innerHeight + scrollY >= root.scrollHeight - 1 && scrollY > 0) index = headings.length - 1;
  outline.forEach((link, i) => link.classList.toggle("active", i === Math.max(0, index)));
}
trackSection();
addEventListener("scroll", trackSection, { passive: true });
addEventListener("resize", trackSection);
find(".mobile").onclick = e => {
  if (e.target.closest("a")) find(".mobile").open = false;
};

const finder = find("#finder");
const input = find("#finder input");
const results = find("#finder section");
const normalize = text => text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");

function showMatches() {
  const q = normalize(input.value.trim());
  const terms = q.split(/\s+/);
  const matches = [];
  for (const [name, page, url, body] of searchEntries) {
    const title = normalize(name);
    const path = normalize(page + "." + name);
    const text = path + " " + normalize(body);
    if (!q && url.includes("#")) continue;
    if (!terms.every(term => text.includes(term))) continue;
    const rank = !q
      ? 0
      : title === q || path === q
        ? 4
        : title.startsWith(q)
          ? 3
          : title.includes(q) || path.includes(q)
            ? 2
            : 1;
    matches.push({ name, page, url, rank });
  }
  results.replaceChildren();
  for (const match of matches.sort((a, b) => b.rank - a.rank).slice(0, 30)) {
    const link = document.createElement("a");
    link.href = match.url;
    const meta = document.createElement("small");
    meta.textContent = match.page;
    link.append(meta, match.name);
    link.onclick = () => finder.close();
    results.append(link);
  }
  if (!matches.length) results.textContent = results.dataset.none;
  else results.firstElementChild.classList.add("active");
  results.scrollTop = 0;
}
function openSearch() {
  if (drawer.open) drawer.close();
  finder.showModal();
  input.select();
  showMatches();
}
if (!/Mac|iPhone|iPad/.test(navigator.platform)) find("kbd").textContent = "Ctrl K";
find(".search").onclick = openSearch;
input.oninput = showMatches;
document.addEventListener("keydown", event => {
  if (event.isComposing) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    openSearch();
    return;
  }
  if (!finder.open || event.target !== input) return;
  const current = results.querySelector(".active");
  if (!current) return;
  if (event.key === "Enter") current.click();
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  event.preventDefault();
  const next =
    event.key === "ArrowDown"
      ? current.nextElementSibling || results.firstElementChild
      : current.previousElementSibling || results.lastElementChild;
  current.classList.remove("active");
  next.classList.add("active");
  next.scrollIntoView({ block: "nearest" });
});
