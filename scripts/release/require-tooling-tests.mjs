// The built-in spec reporter still prints the names. Check the aggregate summary only once.
export default async function* requireToolingTests(events) {
  for await (const { type, data } of events) {
    if (process.env.CI !== "true" || type !== "test:summary" || data.file) continue;
    const { skipped, todo } = data.counts;
    if (skipped || todo) {
      process.exitCode = 1;
      yield `Unexpected incomplete tooling tests: ${skipped} skipped, ${todo} todo.\n`;
    }
  }
}
