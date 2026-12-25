/**
 * Lightweight NDJSON reporter for Node 22 built-in test runner (`node --test`).
 * Streams structured test pass/fail/coverage events so tests/run-all.mjs can build
 * clean plain-English terminal, Markdown, and HTML reports without line collisions.
 */
export default async function* jsonReporter(source) {
  for await (const event of source) {
    if (event.type === 'test:pass' || event.type === 'test:fail') {
      const data = event.data || {};
      const errMsg = data.details?.error?.cause?.message || data.details?.error?.message || null;
      yield `${JSON.stringify({
        event: event.type,
        name: data.name,
        file: data.file || null,
        nesting: data.nesting ?? 0,
        kind: data.details?.type || 'test',
        durationMs: Number(data.details?.duration_ms || 0),
        skip: Boolean(data.skip),
        todo: Boolean(data.todo),
        error: errMsg,
      })}\n`;
    } else if (event.type === 'test:coverage') {
      const summary = event.data?.summary;
      if (summary) {
        yield `${JSON.stringify({
          event: 'test:coverage',
          totals: summary.totals,
          files: (summary.files || []).map((f) => ({
            path: f.path,
            linePercent: f.coveredLinePercent,
            branchPercent: f.coveredBranchPercent,
            functionPercent: f.coveredFunctionPercent,
          })),
        })}\n`;
      }
    }
  }
}
