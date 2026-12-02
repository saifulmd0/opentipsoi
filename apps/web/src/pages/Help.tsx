import { Fragment, useEffect, useMemo, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import guide from "../help/guide-bn.md?raw";

/**
 * The Bangla user guide (src/help/guide-bn.md), shown inside the app. The same file reads
 * well on GitHub, so it is written in plain Markdown; this renders the small part of
 * Markdown it uses: headings, paragraphs, lists, tables, quotes, images, bold, code and links.
 */

type Block =
  | { kind: "heading"; level: number; text: string; id: string }
  | { kind: "para"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "quote"; text: string }
  | { kind: "table"; head: string[]; rows: string[][] }
  | { kind: "image"; alt: string; src: string };

/** Pictures live in apps/web/public/guide; the Markdown points there relatively for GitHub. */
const imageUrl = (src: string) => (src.includes("public/") ? `/${src.slice(src.indexOf("public/") + 7)}` : src);

function slug(text: string, used: Map<string, number>) {
  const base =
    text
      .toLowerCase()
      .replace(/[*`]/g, "")
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, "") || "section";
  const n = used.get(base) ?? 0;
  used.set(base, n + 1);
  return n ? `${base}-${n}` : base;
}

export function parseGuide(md: string): Block[] {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  const used = new Map<string, number>();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      blocks.push({ kind: "heading", level: h[1]!.length, text: h[2]!, id: slug(h[2]!, used) });
      i++;
      continue;
    }
    const img = /^!\[([^\]]*)\]\(([^)]+)\)\s*$/.exec(line.trim());
    if (img) {
      blocks.push({ kind: "image", alt: img[1]!, src: imageUrl(img[2]!) });
      i++;
      continue;
    }
    if (line.startsWith(">")) {
      const text: string[] = [];
      while (i < lines.length && lines[i]!.startsWith(">")) text.push(lines[i++]!.replace(/^>\s?/, ""));
      blocks.push({ kind: "quote", text: text.join(" ") });
      continue;
    }
    if (line.startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.startsWith("|")) {
        const cells = lines[i++]!.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-+:?$/.test(c))) rows.push(cells);
      }
      blocks.push({ kind: "table", head: rows[0] ?? [], rows: rows.slice(1) });
      continue;
    }
    const listItem = /^(\s*)(-|\d+\.)\s+(.*)$/;
    if (listItem.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (i < lines.length && lines[i]!.trim()) {
        const m = listItem.exec(lines[i]!);
        if (m) items.push(m[3]!);
        else items[items.length - 1] += ` ${lines[i]!.trim()}`;
        i++;
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }
    const text: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#|>|\||!\[|\s*(-|\d+\.)\s)/.test(lines[i]!)) text.push(lines[i++]!.trim());
    blocks.push({ kind: "para", text: text.join(" ") });
  }
  return blocks;
}

/** **bold**, `code`, [text](link) and bare https:// links. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)|(https?:\/\/[^\s)]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) out.push(<strong key={k++}>{m[1]}</strong>);
    else if (m[2]) out.push(<code key={k++}>{m[2]}</code>);
    else if (m[3]) out.push(<a key={k++} href={m[4]} target={m[4]!.startsWith("http") ? "_blank" : undefined} rel="noreferrer">{m[3]}</a>);
    else if (m[5]) out.push(<a key={k++} href={m[5]} target="_blank" rel="noreferrer">{m[5]}</a>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function HelpPage() {
  const blocks = useMemo(() => parseGuide(guide), []);
  const toc = blocks.filter((b): b is Extract<Block, { kind: "heading" }> => b.kind === "heading" && b.level === 2);
  const { hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView();
  }, [hash]);

  return (
    <div className="guide" lang="bn">
      <nav className="guide-toc no-print" aria-label="সূচিপত্র">
        <strong>সূচিপত্র</strong>
        <ol>
          {toc.map((h) => (
            <li key={h.id}>
              <a href={`#${h.id}`}>{h.text}</a>
            </li>
          ))}
        </ol>
      </nav>
      <article className="guide-body">
        {blocks.map((b, n) => {
          switch (b.kind) {
            case "heading": {
              const Tag = `h${b.level}` as "h1" | "h2" | "h3" | "h4";
              return (
                <Tag key={n} id={b.id}>
                  {inline(b.text)}
                </Tag>
              );
            }
            case "para":
              return <p key={n}>{inline(b.text)}</p>;
            case "quote":
              return (
                <aside key={n} className="guide-note">
                  {inline(b.text)}
                </aside>
              );
            case "list": {
              const List = b.ordered ? "ol" : "ul";
              return (
                <List key={n}>
                  {b.items.map((it, j) => (
                    <li key={j}>{inline(it)}</li>
                  ))}
                </List>
              );
            }
            case "table":
              return (
                <div key={n} className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        {b.head.map((c, j) => (
                          <th key={j}>{inline(c)}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {b.rows.map((r, j) => (
                        <tr key={j}>
                          {r.map((c, x) => (
                            <td key={x}>{inline(c)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            case "image":
              return (
                <figure key={n} className={b.src.includes("/portal-") ? "guide-shot phone" : "guide-shot"}>
                  <a href={b.src} target="_blank" rel="noreferrer" title="বড় করে দেখুন">
                    <img src={b.src} alt={b.alt} loading="lazy" />
                  </a>
                  {b.alt && <figcaption>{b.alt}</figcaption>}
                </figure>
              );
            default:
              return <Fragment key={n} />;
          }
        })}
      </article>
    </div>
  );
}
