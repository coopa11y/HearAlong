// Full CI runs must exercise every collected test. Local filtered runs use the default reporters.
export default class RequireTests {
  // Vitest reports both todo and skip as skipped, including tests under skipped suites.
  onTestRunEnd(modules) {
    for (const module of modules) {
      for (const test of module.children.allTests("skipped")) {
        console.error(`Unexpected skipped or todo test: ${test.fullName}`);
        process.exitCode = 1;
      }
    }
  }

  // Playwright's final outcomes include tests skipped at runtime with test.fixme().
  onBegin(_config, suite) {
    this.suite = suite;
  }

  onEnd(result) {
    if (result.status !== "passed") return;
    const skipped = this.suite.allTests().filter(test => test.outcome() === "skipped");
    if (!skipped.length) return;
    for (const test of skipped)
      console.error(`Unexpected skipped test: ${test.titlePath().filter(Boolean).join(" > ")}`);
    return { status: "failed" };
  }
}
