const MEMORY_GB_PER_VCPU = 2;

export function formatSandboxSize(vcpus: number | null): string {
  if (vcpus === null) return "Vercel default";
  return `${vcpus} vCPU${vcpus === 1 ? "" : "s"} · ${vcpus * MEMORY_GB_PER_VCPU} GB`;
}
