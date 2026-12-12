// Emitted as hashed files and lazy-loaded: inlining them added ~270 KB to the HTML.
const iconUrls = import.meta.glob<string>("./icons/*.svg", {
  query: "?url&no-inline",
  import: "default",
  eager: true,
});

function toFilename(name: string) {
  return (
    name
      .toLowerCase()
      .replace(/#/g, "sharp")
      .replace(/\//g, "-")
      .replace(/\s+/g, "-")
      .replace(/\./g, "") + ".svg"
  );
}

export function getIcon(name: string): string | undefined {
  const key = `./icons/${toFilename(name)}`;
  return iconUrls[key];
}
