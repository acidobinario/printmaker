const themeKey = "printmaker.studioTheme";
let studioDark = false;
try {
  studioDark = localStorage.getItem(themeKey) === "dark";
} catch {
  // The toggle still works for this visit if browser storage is unavailable.
}

const themeButton = document.getElementById("themeBtn");

function applyTheme() {
  themeButton.setAttribute("aria-pressed", String(studioDark));
  document.documentElement.toggleAttribute("data-studio-dark", studioDark);
}

themeButton.addEventListener("click", () => {
  studioDark = !studioDark;
  applyTheme();
  try {
    localStorage.setItem(themeKey, studioDark ? "dark" : "light");
  } catch {
    // Keep the in-memory preference.
  }
});
applyTheme();

const editor = document.querySelector("main > .card");
editor.classList.add("design-editor");
const heading = document.createElement("h2");
heading.className = "design-title";
heading.textContent = "Create a print";
editor.prepend(heading);

const tabs = [...editor.querySelectorAll('[role="tab"]')];
editor.querySelector('[role="tablist"]').setAttribute("aria-label", "Print workspace");
for (const tab of tabs) {
  tab.id = `tab-${tab.dataset.tab}`;
  const panel = document.getElementById(`panel-${tab.dataset.tab}`);
  tab.setAttribute("aria-controls", panel.id);
  panel.setAttribute("role", "tabpanel");
  panel.setAttribute("aria-labelledby", tab.id);

  tab.addEventListener("keydown", (event) => {
    const index = tabs.indexOf(tab);
    const next = {
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    tabs[next].click();
    tabs[next].focus();
  });
  tab.addEventListener("click", () => updateTabStops(tab));
}
function updateTabStops(selected) {
  for (const tab of tabs) {
    tab.tabIndex = tab === selected ? 0 : -1;
  }
}
updateTabStops(tabs.find((tab) => tab.getAttribute("aria-selected") === "true"));

for (const kind of ["image", "text"]) {
  const panel = document.getElementById(`panel-${kind}`);
  const source = document.createElement("section");
  source.className = "design-source";

  const title = document.createElement("h3");
  title.textContent = kind === "image" ? "Source image" : "Print text";
  source.append(title);

  const hint = panel.querySelector(".hint");
  hint.textContent = kind === "image"
    ? "Choose a photo, then drag it in the preview to reposition it."
    : "Enter your text, then adjust its size and position on the strip.";
  source.append(hint);

  if (kind === "image") {
    const picker = panel.querySelector(".file-picker");
    picker.querySelector("span").textContent = "Choose photo";
    source.append(picker);
    const filename = document.createElement("span");
    filename.className = "design-filename";
    filename.setAttribute("role", "status");
    const input = picker.querySelector("input");
    input.addEventListener("change", () => {
      filename.textContent = input.files[0]?.name ?? "";
    });
    source.append(filename);
    document.getElementById("imageEmptyMsg").textContent = "Your image will appear here";
  } else {
    const input = document.getElementById("textInput");
    input.setAttribute("aria-label", "Text to print");
    source.append(input, panel.querySelector(".text-controls"));
  }

  const stage = document.createElement("section");
  stage.className = "design-stage";
  const header = document.createElement("header");
  header.innerHTML = "<h3>Print preview</h3><span>150 px tall</span>";
  const preview = panel.querySelector(".preview-wrap");
  preview.tabIndex = 0;
  preview.setAttribute("aria-label", "Scrollable print strip");
  stage.append(header, preview, panel.querySelector(".transform-controls"));
  panel.append(source, stage);
}

const log = document.querySelector(".log-card");
const details = document.createElement("details");
details.className = "design-log";
const summary = document.createElement("summary");
summary.textContent = "Activity log";
details.append(summary, document.getElementById("logPanel"));
log.replaceWith(details);
