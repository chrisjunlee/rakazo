import { ComputerProviderDescriptorSchema } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  assertComputerProviderUrl,
  computerProviderDescriptor,
  computerProviderDescriptors,
  computerProviderRegistry,
} from "./computer-provider-registry.js";
import { computerProviders } from "./computer-providers.js";
import { createSandboxProvider } from "./sandbox/sandbox-factory.js";

// Every descriptor uses this same offline suite. No credentials or vendor connections are needed.
describe.each(computerProviderRegistry)("$id settings conformance", (descriptor) => {
  function validValues() {
    return Object.fromEntries(
      descriptor.fields
        .filter((field) => field.required)
        .map((field) => [
          field.key,
          field.kind === "url"
            ? "https://gateway.example.com/mcp"
            : field.kind === "select"
              ? field.options![0]!.value
              : "example-value",
        ]),
    );
  }
  it("has a public, serializable field schema with unique keys", () => {
    expect(ComputerProviderDescriptorSchema.safeParse(descriptor).success).toBe(true);
    expect(new Set(descriptor.fields.map((field) => field.key)).size).toBe(
      descriptor.fields.length,
    );
    expect(descriptor.id).not.toBe("default");
    for (const field of descriptor.fields) {
      expect(field.key).toMatch(/^[a-zA-Z][a-zA-Z0-9]*$/);
      if (field.destination)
        expect(descriptor.fields.some((f) => f.key === field.destination && f.kind === "url")).toBe(
          true,
        );
      if (field.kind === "select") expect(field.options?.length).toBeGreaterThan(0);
    }
    const publicView = computerProviderDescriptors().find((entry) => entry.id === descriptor.id)!;
    expect(Object.keys(publicView).sort()).toEqual(["capabilities", "displayName", "fields", "id"]);
    expect(JSON.stringify(publicView)).not.toContain("example-value");
  });
  it("rejects unknown fields and missing required input", () => {
    expect(() => descriptor.verify({ ...validValues(), unknown: "value" })).toThrow();
    for (const field of descriptor.fields.filter((field) => field.required)) {
      expect(() => descriptor.verify({ ...validValues(), [field.key]: "" })).toThrow();
    }
  });
  it("rejects insecure URLs and constructs options through the existing factory", async () => {
    for (const field of descriptor.fields.filter((field) => field.kind === "url")) {
      for (const bad of [
        "http://gateway.example.com",
        "https://127.0.0.1",
        "https://[::1]",
        "https://169.254.169.254",
        "https://localhost",
        "https://user:secret@example.com",
        "https://example.com/#secret",
      ]) {
        expect(() => descriptor.verify({ ...validValues(), [field.key]: bad })).toThrow();
      }
    }
    const provider = await createSandboxProvider(descriptor.id, descriptor.verify(validValues()));
    expect(provider.describe().id).toBe(descriptor.id);
  });
});

it("sets every Settings field through the same environment binding the deployment reads", () => {
  for (const definition of Object.values(computerProviders)) {
    for (const field of definition.settings?.fields ?? []) {
      expect(definition.env).toHaveProperty(field.option);
    }
  }
});

it("only offers declared account providers", () => {
  const offered = computerProviderDescriptors(true);
  expect(offered.length).toBeGreaterThan(0);
  expect(offered.every((provider) => provider.capabilities.perAccount)).toBe(true);
  expect(() => computerProviderDescriptor("unregistered")).toThrow();
});

it("returns only the options a provider's fields set, so other environment options remain", () => {
  const railway = computerProviderDescriptor("railway").verify({
    apiToken: "test-token",
    environmentId: "test-env",
  });
  expect(railway).toHaveProperty("railwaySandboxRegion", undefined);
  expect(railway).not.toHaveProperty("railwayMaxWorkspaceFileBytes");
  const wuying = computerProviderDescriptor("wuying").verify({
    desktopId: "ecd-test",
    endUserId: "test-user",
    accessKeyId: "test-id",
    accessKeySecret: "test-secret",
    mcpUrl: "https://gateway.example.com/mcp",
    mcpToken: "test-token",
  });
  // A blank region means the provider's default, not the environment's region.
  expect(wuying).toHaveProperty("wuyingRegionId", undefined);
});

describe("incus settings and allowPrivateUrls policy", () => {
  const baseValues = {
    url: "https://100.71.218.115:8443",
    clientCert: "-----BEGIN CERTIFICATE-----\\nCERT\\n-----END CERTIFICATE-----",
    clientKey: "-----BEGIN PRIVATE KEY-----\\nKEY\\n-----END PRIVATE KEY-----",
  };

  it("exposes incus as a deployment-only provider with allowPrivateUrls and PEM fields", () => {
    const incus = computerProviderDescriptor("incus");
    expect(incus.displayName).toBe("Incus");
    expect(incus.capabilities).toEqual({
      perAccount: false,
      signIn: false,
      allowPrivateUrls: true,
    });
    expect(computerProviderDescriptors(true).some((entry) => entry.id === "incus")).toBe(false);
    expect(incus.fields.map((field) => field.key)).toEqual([
      "url",
      "clientCert",
      "clientKey",
      "serverCert",
      "project",
      "computerImage",
      "cpuLimit",
      "memoryLimit",
      "processLimit",
    ]);
    for (const key of ["clientCert", "clientKey", "serverCert"]) {
      const field = incus.fields.find((entry) => entry.key === key)!;
      expect(field.kind).toBe("secret");
      expect(field.format).toBe("pem");
      expect(field.destination).toBe("url");
    }
    expect(incus.fields.find((entry) => entry.key === "serverCert")?.required).toBe(false);
  });

  it("allows private/LAN/Tailscale HTTPS URLs only for admin deployment scope + allowPrivateUrls", () => {
    const incus = computerProviderDescriptor("incus");
    for (const url of [
      "https://100.71.218.115:8443",
      "https://192.168.1.50:8443",
      "https://10.0.0.5:8443",
      "https://incus.internal:8443",
    ]) {
      const verified = incus.verify({ ...baseValues, url }, { scope: "deployment" });
      expect(verified.publicUrlsOnly).toBe(false);
      expect(verified.incusUrl).toBe(url);
      expect(() => incus.verify({ ...baseValues, url })).toThrow();
      expect(() => incus.verify({ ...baseValues, url }, { scope: "account" })).toThrow();
    }

    for (const bad of [
      "http://192.168.1.50:8443",
      "https://user:pass@192.168.1.50:8443",
      "https://192.168.1.50:8443/#fragment",
      "https://169.254.169.254:8443",
      "https://metadata.google.internal:8443",
      "https://[::ffff:169.254.169.254]:8443",
    ]) {
      expect(() => incus.verify({ ...baseValues, url: bad }, { scope: "deployment" })).toThrow();
      expect(() =>
        assertComputerProviderUrl(bad, "Incus API URL", { allowPrivateUrls: true }),
      ).toThrow();
    }

    // Providers without allowPrivateUrls remain strictly public-HTTPS-only even in deployment scope.
    const wuying = computerProviderDescriptor("wuying");
    expect(() =>
      wuying.verify(
        {
          desktopId: "ecd-test",
          endUserId: "test-user",
          accessKeyId: "test-id",
          accessKeySecret: "test-secret",
          mcpUrl: "https://192.168.1.50:8443/mcp",
          mcpToken: "test-token",
        },
        { scope: "deployment" },
      ),
    ).toThrow();
  });

  it("allows up to 16384 chars for PEM fields and normalizes escaped newlines", () => {
    const incus = computerProviderDescriptor("incus");
    const longPem = "A".repeat(16_384);
    const verified = incus.verify(
      {
        ...baseValues,
        serverCert: longPem,
      },
      { scope: "deployment" },
    );
    expect(verified.incusClientCert).toBe(
      "-----BEGIN CERTIFICATE-----\nCERT\n-----END CERTIFICATE-----",
    );
    expect(verified.incusClientKey).toBe(
      "-----BEGIN PRIVATE KEY-----\nKEY\n-----END PRIVATE KEY-----",
    );
    expect(verified.incusServerCert).toBe(longPem);
    expect(() =>
      incus.verify({ ...baseValues, serverCert: "A".repeat(16_385) }, { scope: "deployment" }),
    ).toThrow(/too long/);
    expect(() =>
      incus.verify({ ...baseValues, computerImage: "A".repeat(4097) }, { scope: "deployment" }),
    ).toThrow(/too long/);
  });
});
