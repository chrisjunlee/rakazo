import { DEFAULT_COMPUTER_SCREEN } from "@rakazo/core";
import type { ComputerProviderDefinition } from "../../../computers/computer-provider-descriptor.js";
import {
  extractHostAddress,
  linuxComputerBrowsers,
  pem,
} from "../../../computers/computer-provider-descriptor.js";

export const incusComputer: ComputerProviderDefinition = {
  capabilities: {
    browsers: linuxComputerBrowsers,
    terminal: true,
    inPlaceUpdate: true,
    forceRestart: false,
    nativeShell: false,
    runsOnUserMachine: false,
    screen: DEFAULT_COMPUTER_SCREEN,
    serverHomeMount: "never",
    serverOwnsStoredTeamHome: true,
    storedHomeIsBackup: false,
  },
  env: {
    incusUrl: { name: "INCUS_SANDBOX_URL", required: true },
    incusClientCert: { name: "INCUS_SANDBOX_CLIENT_CERT", read: pem, required: true },
    incusClientKey: { name: "INCUS_SANDBOX_CLIENT_KEY", read: pem, required: true },
    incusServerCert: { name: "INCUS_SANDBOX_SERVER_CERT", read: pem },
    incusProject: { name: "INCUS_SANDBOX_PROJECT" },
    incusComputerImage: { name: "INCUS_SANDBOX_COMPUTER_IMAGE" },
    incusCpuLimit: { name: "INCUS_SANDBOX_CPU_LIMIT" },
    incusMemoryLimit: { name: "INCUS_SANDBOX_MEMORY_LIMIT" },
    incusProcessLimit: { name: "INCUS_SANDBOX_PROCESS_LIMIT" },
  },
  settings: {
    displayName: "Incus",
    perAccount: false,
    allowPrivateUrls: true,
    fields: [
      {
        key: "url",
        option: "incusUrl",
        label: "Incus API URL",
        kind: "url",
        placeholder: "https://100.71.218.115:8443",
      },
      {
        key: "clientCert",
        option: "incusClientCert",
        label: "Client certificate",
        kind: "secret",
        format: "pem",
        destination: "url",
      },
      {
        key: "clientKey",
        option: "incusClientKey",
        label: "Client private key",
        kind: "secret",
        format: "pem",
        destination: "url",
      },
      {
        key: "serverCert",
        option: "incusServerCert",
        label: "Server certificate",
        kind: "secret",
        format: "pem",
        destination: "url",
        description: "Optional self-signed Incus server certificate to pin for TLS.",
      },
      {
        key: "project",
        option: "incusProject",
        label: "Project",
        kind: "text",
        default: "default",
        placeholder: "default",
      },
      {
        key: "computerImage",
        option: "incusComputerImage",
        label: "Computer image",
        kind: "text",
        placeholder: "ghcr.io/elie222/rakazo/computer:edge",
      },
      {
        key: "cpuLimit",
        option: "incusCpuLimit",
        label: "CPU limit",
        kind: "text",
        default: "2",
        placeholder: "2",
      },
      {
        key: "memoryLimit",
        option: "incusMemoryLimit",
        label: "Memory limit",
        kind: "text",
        default: "2GiB",
        placeholder: "2GiB",
      },
      {
        key: "processLimit",
        option: "incusProcessLimit",
        label: "Process limit",
        kind: "text",
        default: "2048",
        placeholder: "2048",
      },
    ],
    async verifyConnection(values, signal) {
      const { verifyIncusConnection } = await import("./incus-sandbox.js");
      return verifyIncusConnection(
        {
          url: values.url ?? "",
          clientCert: values.clientCert ?? "",
          clientKey: values.clientKey ?? "",
          serverCert: values.serverCert,
          project: values.project,
        },
        signal,
      );
    },
  },
  hostAddress: (opts) => extractHostAddress(opts.incusUrl),
  async create(opts) {
    const { IncusSandboxProvider } = await import("./incus-sandbox.js");
    return new IncusSandboxProvider({
      url: opts.incusUrl!,
      clientCert: opts.incusClientCert!,
      clientKey: opts.incusClientKey!,
      serverCert: opts.incusServerCert,
      project: opts.incusProject,
      computerImage: opts.incusComputerImage,
      cpuLimit: opts.incusCpuLimit,
      memoryLimit: opts.incusMemoryLimit,
      processLimit: opts.incusProcessLimit,
      unreferencedMachines: opts.unreferencedMachines,
    });
  },
};
