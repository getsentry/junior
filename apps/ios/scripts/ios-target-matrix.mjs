/**
 * `actions/github-script` step that builds the `modules` matrix of
 * `.github/workflows/ios.yml` from the XcodeGen target graph in
 * `apps/ios/project.yml`, so a new module gets a build job, and a new
 * dependency changes its cache key, with no change to the workflow.
 */

const IOS_DIR = "apps/ios";
const SPEC_QUERY = '{"targetTemplates": .targetTemplates, "targets": .targets}';

/**
 * A target with its templates applied. Lists from the templates and the
 * target are joined, which is enough to read its type, sources, and
 * dependencies.
 */
function resolveTarget(spec, name) {
  const target = spec.targets[name];
  if (!target) throw new Error(`project.yml has no target ${name}`);
  const layers = [
    ...(target.templates ?? []).map(
      (template) => spec.targetTemplates?.[template],
    ),
    target,
  ];
  return {
    type: layers.findLast((layer) => layer?.type)?.type,
    sources: layers.flatMap((layer) => layer?.sources ?? []),
    dependencies: layers.flatMap((layer) => layer?.dependencies ?? []),
  };
}

/** The target and every target it depends on, directly or through another. */
function withDependencies(spec, name, seen = new Set()) {
  if (seen.has(name)) return seen;
  seen.add(name);
  for (const dependency of resolveTarget(spec, name).dependencies) {
    if (dependency.target) withDependencies(spec, dependency.target, seen);
  }
  return seen;
}

/**
 * One matrix entry for each static library target: its name, and the globs of
 * the sources that it and its dependencies compile, one per line, for
 * `hashFiles`. A source may be a folder or a file, so each path gets both
 * itself and `/**`; `hashFiles` hashes only files.
 */
export function modulesMatrix(spec) {
  const include = Object.keys(spec.targets ?? {})
    .filter((name) => resolveTarget(spec, name).type === "library.static")
    .map((name) => {
      const paths = [...withDependencies(spec, name)].flatMap((target) =>
        resolveTarget(spec, target).sources.map((source) =>
          (typeof source === "string" ? source : source.path).replaceAll(
            "${target_name}",
            target,
          ),
        ),
      );
      const sources = [...new Set(paths)].flatMap((path) => [
        `${IOS_DIR}/${path}`,
        `${IOS_DIR}/${path}/**`,
      ]);
      return { target: name, sources: sources.join("\n") };
    });
  if (include.length === 0)
    throw new Error("project.yml has no static library targets");
  return { include };
}

/** Read the target graph with `yq` and set the `matrix` output. */
export async function writeModulesMatrix({ core, exec }) {
  const { stdout } = await exec.getExecOutput(
    "yq",
    ["-o=json", SPEC_QUERY, `${IOS_DIR}/project.yml`],
    {
      silent: true,
    },
  );
  const matrix = modulesMatrix(JSON.parse(stdout));
  core.info(
    `Modules: ${matrix.include.map((entry) => entry.target).join(", ")}`,
  );
  core.setOutput("matrix", JSON.stringify(matrix));
}
