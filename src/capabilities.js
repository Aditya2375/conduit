// What this server exposes: three tools, one resource per chapter, two prompts.
// The corpus is the Rust book, so the tools are useful out of the box.

import { tokenize, queryTerms } from './text.js';

export function buildDocsCapabilities(book) {
  const docs = book.docs;
  const byId = new Map(docs.map((d) => [d.id, d]));

  const chunks = [];
  for (const doc of docs) {
    const sentences = doc.text.match(/[^.!?]*[.!?]+["')\]]*\s*/g) || [doc.text];
    let buffer = '';
    for (const s of sentences) {
      buffer += s;
      if (buffer.length >= 600) { chunks.push({ docId: doc.id, title: doc.title, text: buffer }); buffer = ''; }
    }
    if (buffer.trim()) chunks.push({ docId: doc.id, title: doc.title, text: buffer });
  }

  const postings = new Map();
  const lengths = new Int32Array(chunks.length);
  let total = 0;
  chunks.forEach((c, i) => {
    const tokens = tokenize(c.text);
    lengths[i] = tokens.length;
    total += tokens.length;
    const local = new Map();
    for (const t of tokens) local.set(t, (local.get(t) || 0) + 1);
    for (const [t, tf] of local) {
      let list = postings.get(t);
      if (!list) { list = new Map(); postings.set(t, list); }
      list.set(i, tf);
    }
  });
  const N = chunks.length;
  const avgdl = total / Math.max(1, N);
  const idf = new Map();
  for (const [t, list] of postings) idf.set(t, Math.log(1 + (N - list.size + 0.5) / (list.size + 0.5)));

  function search(query, limit) {
    const terms = queryTerms(query);
    const scores = new Float64Array(N);
    for (const [term, weight] of terms) {
      const list = postings.get(term);
      if (!list) continue;
      const w = idf.get(term);
      for (const [i, tf] of list) {
        const denom = tf + 1.2 * (1 - 0.75 + 0.75 * (lengths[i] / avgdl));
        scores[i] += weight * w * ((tf * 2.2) / denom);
      }
    }
    const ranked = [];
    for (let i = 0; i < N; i++) if (scores[i] > 0) ranked.push({ i, score: scores[i] });
    ranked.sort((a, b) => b.score - a.score);
    return ranked.slice(0, limit).map(({ i, score }) => ({
      chapter: chunks[i].docId,
      title: chunks[i].title,
      score: Number(score.toFixed(3)),
      snippet: chunks[i].text.replace(/\s+/g, ' ').slice(0, 300),
    }));
  }

  const tools = [
    {
      name: 'search_docs',
      title: 'Search the book',
      description: 'Full-text search over 111 chapters of The Rust Programming Language. Returns chapter ids, titles, scores and a snippet.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'words to look for', minLength: 1, maxLength: 200 },
          limit: { type: 'integer', description: 'how many results', minimum: 1, maximum: 10 },
        },
        required: ['query'],
        additionalProperties: false,
      },
      outputSchema: {
        type: 'object',
        properties: {
          results: {
            type: 'array',
            items: {
              type: 'object',
              properties: { chapter: { type: 'string' }, title: { type: 'string' }, score: { type: 'number' }, snippet: { type: 'string' } },
              required: ['chapter', 'title', 'score', 'snippet'],
            },
          },
        },
        required: ['results'],
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
      run({ query, limit }) {
        const results = search(query, limit || 5);
        return {
          structured: { results },
          text: results.map((r) => `${r.chapter} (${r.score}): ${r.snippet}`).join('\n\n') || 'No matches.',
        };
      },
    },
    {
      name: 'get_section',
      title: 'Read a chapter',
      description: 'Return the text of one chapter by id, capped at 6000 characters so it fits in a context window.',
      inputSchema: {
        type: 'object',
        properties: {
          chapter: { type: 'string', description: 'chapter id, e.g. ch04-01-what-is-ownership', minLength: 3, maxLength: 80 },
          maxChars: { type: 'integer', minimum: 200, maximum: 6000 },
        },
        required: ['chapter'],
        additionalProperties: false,
      },
      outputSchema: {
        type: 'object',
        properties: { chapter: { type: 'string' }, title: { type: 'string' }, chars: { type: 'integer' }, text: { type: 'string' }, truncated: { type: 'boolean' } },
        required: ['chapter', 'title', 'chars', 'text', 'truncated'],
      },
      annotations: { readOnlyHint: true },
      run({ chapter, maxChars }) {
        const doc = byId.get(chapter);
        if (!doc) throw new Error(`No chapter with id "${chapter}". Use list_sections to see the ids.`);
        const cap = maxChars || 6000;
        const text = doc.text.slice(0, cap);
        return { structured: { chapter: doc.id, title: doc.title, chars: doc.text.length, text, truncated: doc.text.length > cap } };
      },
    },
    {
      name: 'list_sections',
      title: 'List chapters',
      description: 'Every chapter id and title, so a client can pick one to read.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema: {
        type: 'object',
        properties: {
          sections: {
            type: 'array',
            items: { type: 'object', properties: { chapter: { type: 'string' }, title: { type: 'string' }, chars: { type: 'integer' } }, required: ['chapter', 'title', 'chars'] },
          },
        },
        required: ['sections'],
      },
      annotations: { readOnlyHint: true },
      run() {
        const sections = docs.map((d) => ({ chapter: d.id, title: d.title, chars: d.text.length }));
        return { structured: { sections }, text: `${sections.length} chapters. First: ${sections.slice(0, 5).map((s) => s.chapter).join(', ')}` };
      },
    },
  ];

  const resources = [
    {
      uri: 'docs://index',
      name: 'Chapter index',
      title: 'Every chapter, one line each',
      description: 'The table of contents as markdown.',
      text: docs.map((d) => `- ${d.id} — ${d.title} (${d.text.length} chars)`).join('\n'),
    },
    ...docs.map((d) => ({
      uri: `docs://${d.id}`,
      name: d.id,
      title: d.title,
      description: `${d.title} — ${d.text.length} characters`,
      text: d.text,
    })),
  ];

  const prompts = [
    {
      name: 'explain_topic',
      title: 'Explain a topic from the book',
      description: 'Ask the model to search the book and explain a topic with chapter citations.',
      arguments: [{ name: 'topic', description: 'what to explain', required: true }],
      render(args) {
        const topic = (args.topic || 'ownership').slice(0, 120);
        return {
          description: `Explain ${topic} using the book`,
          messages: [
            {
              role: 'user',
              content: { type: 'text', text: `Search the book for "${topic}", read the two best chapters with get_section, then explain the topic in under 200 words and cite each claim as chapter-id.` },
            },
          ],
        };
      },
    },
    {
      name: 'find_counterexample',
      title: 'Find a counterexample',
      description: 'Ask for the case where a rule does not apply, which is usually where the learning is.',
      arguments: [{ name: 'rule', description: 'the rule to test', required: true }],
      render(args) {
        const rule = (args.rule || 'borrowing').slice(0, 120);
        return {
          description: `Counterexample to ${rule}`,
          messages: [
            { role: 'user', content: { type: 'text', text: `Using search_docs and get_section, find a case in the book where "${rule}" does not apply, and explain why. Cite chapter ids.` } },
          ],
        };
      },
    },
  ];

  return { tools, resources, prompts, stats: { chapters: docs.length, chunks: N, chars: docs.reduce((n, d) => n + d.text.length, 0) } };
}
