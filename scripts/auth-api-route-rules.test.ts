import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(import.meta.dirname, "..");
const rulePath = join(repositoryRoot, "tools/biome/auth-api/no-eager-plugin-catalog-import.grit");
const fixturePath = join(repositoryRoot, "tools/biome/auth-api/no-eager-plugin-catalog-import.fixture.ts");
const biomeBinary = join(repositoryRoot, "node_modules/.bin/biome");

interface BiomeDiagnostic {
  readonly category: string;
  readonly severity: string;
  readonly message: string;
  readonly location?: { readonly start?: { readonly line?: number } };
}

function runRule(source: string): readonly BiomeDiagnostic[] {
  const workspace = mkdtempSync(join(tmpdir(), "auth-api-route-rule-"));
  writeFileSync(
    join(workspace, "biome.json"),
    JSON.stringify({
      plugins: [rulePath],
      linter: { enabled: true, rules: { recommended: false } },
      formatter: { enabled: false },
      assist: { enabled: false },
    }),
  );
  const fixture = join(workspace, "fixture.ts");
  writeFileSync(fixture, source);
  const result = spawnSync(biomeBinary, ["check", fixture, `--config-path=${workspace}`, "--reporter=json"], {
    encoding: "utf8",
  });
  const report: { readonly diagnostics?: readonly BiomeDiagnostic[] } = JSON.parse(result.stdout);
  return (report.diagnostics ?? []).filter((diagnostic) => diagnostic.category === "plugin");
}

describe("auth-api route rules", () => {
  it("flags static plugin catalog imports and allows dynamic or type-only imports", () => {
    const source = readFileSync(fixturePath, "utf8");
    const expected = source
      .split("\n")
      .map((line, index) => (line.trimEnd().endsWith("// flag") ? index + 1 : 0))
      .filter((line) => line > 0);
    expect(expected.length).toBeGreaterThan(0);

    const diagnostics = runRule(source);

    expect(diagnostics.filter((diagnostic) => diagnostic.message.includes("errored"))).toEqual([]);
    const flagged = diagnostics.flatMap((diagnostic) => {
      const line = diagnostic.location?.start?.line;
      return line === undefined ? [] : [line];
    });
    expect([...new Set(flagged)].sort((first, second) => first - second)).toEqual(expected);
    expect([...new Set(diagnostics.map((diagnostic) => diagnostic.severity))]).toEqual(["error"]);
  });
});
