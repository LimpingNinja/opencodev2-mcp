// Start an embedded host long enough to print its model catalog as JSON.
import { createSdkHost } from "./sdk-host.ts";

const oc = await createSdkHost();
try {
  const raw = (await oc.model.list({})) as any;
  const arr = Array.isArray(raw) ? raw : (raw?.data ?? []);
  const out = arr.map((m: any) => ({
    id: m.modelID ?? m.id,
    providerID: m.providerID,
    name: m.name,
    family: m.family,
  }));
  process.stdout.write(JSON.stringify(out));
} finally {
  await oc.close();
}
