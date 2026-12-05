// Tiny safe markdown → HTML. Everything is HTML-escaped FIRST, then a small subset is turned
// into tags: headings, lists, fenced/inline code, bold, italic, links (http/https/mailto only).
// No raw HTML ever survives. Agent text is untrusted, so keep it that way.

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c])

function inline(escaped: string): string {
  // Pull inline code out first so its content is not formatted.
  const codes: string[] = []
  let s = escaped.replace(/`([^`]+)`/g, (_, c: string) => `\u0000${codes.push(c) - 1}\u0000`)
  s = s
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/(^|\W)_([^_\s][^_]*)_(?=\W|$)/g, '$1<em>$2</em>')
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => `<code>${codes[Number(i)]}</code>`)
}

export function renderMarkdown(src: string): string {
  const lines = escapeHtml(src.replace(/\r\n?/g, '\n')).split('\n')
  const out: string[] = []
  let list: 'ul' | 'ol' | null = null
  let para: string[] = []
  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`)
    para = []
  }
  const closeList = () => {
    if (list) out.push(`</${list}>`)
    list = null
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^```/.test(line)) {
      flushPara()
      closeList()
      const body: string[] = []
      while (++i < lines.length && !/^```/.test(lines[i])) body.push(lines[i])
      out.push(`<pre><code>${body.join('\n')}</code></pre>`)
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    const item = /^\s*(?:([-*+])|\d+[.)])\s+(.*)$/.exec(line)
    if (heading) {
      flushPara()
      closeList()
      const level = Math.min(heading[1].length + 2, 6) // h1 in a ticket reads as h3
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`)
    } else if (item) {
      flushPara()
      const kind = item[1] ? 'ul' : 'ol'
      if (list !== kind) {
        closeList()
        out.push(`<${kind}>`)
        list = kind
      }
      const box = /^\[([ xX])\]\s+(.*)$/.exec(item[2])
      out.push(box ? `<li>${box[1] === ' ' ? '☐' : '☑'} ${inline(box[2])}</li>` : `<li>${inline(item[2])}</li>`)
    } else if (!line.trim()) {
      flushPara()
      closeList()
    } else {
      closeList()
      para.push(line)
    }
  }
  flushPara()
  closeList()
  return out.join('')
}
