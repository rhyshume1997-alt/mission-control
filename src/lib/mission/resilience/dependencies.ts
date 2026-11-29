export type DependencyFinding = { name: string; spec: string; issue: string };
/** Findings about how dependencies are declared. Vulnerability data comes from the CI audit job, never invented here. */
export function dependencyFindings(pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }): { total: number; findings: DependencyFinding[] } {
  const all = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const findings: DependencyFinding[] = [];
  for (const [name, spec] of Object.entries(all)) {
    if (/^(\*|latest|x|)$/.test(spec)) findings.push({ name, spec, issue: "unbounded version" });
    else if (/^(git|github|http|https|file|link):|^[\w-]+\/[\w.-]+(#.*)?$/.test(spec)) findings.push({ name, spec, issue: "not from the registry" });
    else if (/^>=?/.test(spec)) findings.push({ name, spec, issue: "open-ended range" });
  }
  return { total: Object.keys(all).length, findings };
}
