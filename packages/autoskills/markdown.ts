import { posix } from "node:path";
import { Marked } from "marked";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Render a skill's Markdown for the desk. Skills are third-party content, so raw HTML is shown
 * as text, images are never fetched and only web links are kept. Links between files of the
 * skill become `data-file` so the desk can open them.
 */
export function renderMarkdown(source: string, file: string, files: string[]): string {
  const known = new Set(files);
  const marked = new Marked({
    gfm: true,
    renderer: {
      html: ({ text }) => escapeHtml(text),
      image: ({ text, href }) => `<span class="image">Image: ${escapeHtml(text || href)}</span>`,
      heading({ tokens, depth }) {
        // The panel already uses h1 to h3.
        const level = Math.min(6, depth + 3);
        return `<h${level} class="h${depth}">${this.parser.parseInline(tokens)}</h${level}>\n`;
      },
      link({ href, tokens }) {
        const label = this.parser.parseInline(tokens);
        if (/^https?:\/\//i.test(href))
          return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
        const target = posix.join(posix.dirname(file), href.split("#")[0]);
        return known.has(target)
          ? `<a href="#" data-file="${escapeHtml(target)}">${label}</a>`
          : label;
      },
      code({ text, lang }) {
        const language = lang?.match(/^[\w+#.-]+/)?.[0];
        return `<figure class="code">${
          language ? `<figcaption>${escapeHtml(language)}</figcaption>` : ""
        }<pre tabindex="0"><code>${escapeHtml(text)}</code></pre></figure>\n`;
      },
    },
    hooks: {
      // Wide tables scroll on their own instead of stretching the panel.
      postprocess: (html) =>
        html
          .replaceAll("<table>", '<div class="table" tabindex="0"><table>')
          .replaceAll("</table>", "</table></div>"),
    },
  });
  return marked.parse(source, { async: false });
}
