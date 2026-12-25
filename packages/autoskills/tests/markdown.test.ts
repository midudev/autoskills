import { describe, it } from "node:test";
import { doesNotMatch, match } from "node:assert/strict";
import { renderMarkdown } from "../markdown.ts";

const render = (source: string, file = "SKILL.md", files = ["SKILL.md", "references/a.md"]) =>
  renderMarkdown(source, file, files);

describe("renderMarkdown", () => {
  it("renders tables, nested lists, tasks and fenced code", () => {
    const html = render(
      "# Title\n\n| A | B |\n|---|---|\n| `x` | **y** |\n\n1. One\n   - Nested\n2. Two\n\n- [x] Done\n\n```ts\nconst a = 1 < 2;\n```\n",
    );
    match(html, /<h4 class="h1">Title<\/h4>/);
    match(html, /<div class="table" tabindex="0"><table>[\s\S]*<td><code>x<\/code><\/td>/);
    match(html, /<ol>\s*<li>One\s*<ul>\s*<li>Nested/);
    match(html, /type="checkbox"/);
    match(html, /<figcaption>ts<\/figcaption><pre tabindex="0"><code>const a = 1 &lt; 2;/);
  });

  it("never emits HTML, scripts or remote images from a skill", () => {
    const html = render(
      '<script>alert(1)</script>\n\ntext <img src=x onerror=alert(1)>\n\n[a](javascript:alert(1)) [b](data:text/html,x)\n\n![pixel](https://evil.test/p.png)\n\n```"><img src=x>\n<b>\n```\n\n[c](https://ok.test/"onclick="x)',
    );
    doesNotMatch(html, /<script|<img|<b>|href="(?:javascript|data):|"onclick/i);
    match(html, /Image: pixel/);
  });

  it("opens links to files of the same skill in the desk", () => {
    match(render("[a](references/a.md#top)"), /<a href="#" data-file="references\/a\.md">a<\/a>/);
    match(render("[s](../SKILL.md)", "references/a.md"), /data-file="SKILL\.md"/);
    doesNotMatch(render("[x](../../etc/passwd)"), /<a/);
    match(render("[w](https://a.test/)"), /href="https:\/\/a\.test\/" target="_blank"/);
  });
});
