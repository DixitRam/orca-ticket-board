import { assert, test } from 'orca/testing'
import { renderMarkdown } from './markdown'

test('markdown never lets HTML or script URLs through', () => {
  const out = renderMarkdown('# Hi <img src=x onerror=alert(1)>\n- **b** and *i* `<b>`\n[x](javascript:alert(1)) [ok](https://a.b/?q="x")\n```\n<script>\n```')
  assert.ok(!/<img|<script|<b>|href="javascript/i.test(out), out)
  assert.ok(out.includes('<h3>Hi &lt;img'))
  assert.ok(out.includes('<li><strong>b</strong> and <em>i</em> <code>&lt;b&gt;</code></li>'))
  assert.ok(out.includes('<a href="https://a.b/?q=&quot;x&quot;"'))
  assert.ok(out.includes('<pre><code>&lt;script&gt;</code></pre>'))
})
