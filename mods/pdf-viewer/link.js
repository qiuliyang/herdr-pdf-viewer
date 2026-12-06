import { run } from "herdr";

function resolvePdfPath(link, source) {
  if (link.path) return link.path;
  const raw = String(link.raw || "").trim();
  if (!raw) return null;
  let candidate = raw;
  if (/^file:\/\//i.test(candidate)) {
    try {
      const u = new URL(candidate);
      candidate = decodeURIComponent(u.pathname);
      if (/^\/[A-Za-z]:\//.test(candidate)) candidate = candidate.slice(1);
    } catch {
      return null;
    }
  }
  // Strip optional :line or #Lline suffix from raw text
  candidate = candidate.replace(/(?::\d+(?:-\d+)?(?::\d+)?|#L\d+(?:-L?\d+)?)$/i, "");
  if (!/\.pdf$/i.test(candidate)) return null;
  // Absolute path (Unix or Windows)
  if (/^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(candidate)) return candidate;
  if (source?.cwd) {
    const sep = source.cwd.includes("\\") ? "\\" : "/";
    const base = source.cwd.replace(/[\\/]+$/, "");
    return `${base}${sep}${candidate.replace(/^\.[\\/]/, "")}`;
  }
  return candidate;
}

export async function handleLink(click) {
  const { link, source } = click || {};
  if (!link || link.kind !== "file") return "pass";

  const file = resolvePdfPath(link, source);
  if (!file || !/\.pdf$/i.test(file)) return "pass";

  const modProps = {
    file,
    machine: source?.machine ?? null,
    page: typeof link.line === "number" && link.line >= 1 ? link.line : 1,
  };

  if (source?.pane) {
    run("pane.split", {
      pane: source.pane,
      direction: "right",
      mod: "pdf-viewer",
      props: modProps,
    });
  } else {
    run("tab.new", {
      mod: "pdf-viewer",
      props: modProps,
    });
  }
  return "handled";
}
