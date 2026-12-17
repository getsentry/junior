import config from "./.dependency-cruiser.mjs";

export default {
  forbidden: [
    {
      name: "nitro-build-no-runtime-config",
      comment:
        "The modules that src/nitro.ts loads at build must not load the runtime config in src/chat/config.ts.",
      severity: "error",
      from: {
        path: "^src/nitro\\.ts$",
      },
      to: {
        path: "^src/chat/config\\.ts$",
        reachable: true,
      },
    },
  ],
  options: { ...config.options, parser: "acorn", tsPreCompilationDeps: false },
};
