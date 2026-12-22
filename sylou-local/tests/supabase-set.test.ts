// When the weekly scan says that Supabase has published a newer set (T50).
//
// Run with: deno task test  (from sylou-local/)
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { fromFileUrl } from "https://deno.land/std@0.224.0/path/mod.ts";
import { differences, newestSet, versions } from "./supabase-set.ts";

const file = (path: string) => Deno.readTextFileSync(fromFileUrl(new URL(`../${path}`, import.meta.url)));

Deno.test("every image Sylou Local takes from Supabase's set is compared", () => {
  assertEquals([...versions(file("compose.yaml") + "\n" + file("functions/Dockerfile")).keys()].sort(), [
    "postgrest/postgrest",
    "supabase/edge-runtime",
    "supabase/gotrue",
    "supabase/postgres",
    "supabase/storage-api",
  ]);
});

Deno.test("the newest set is the highest number, whatever the order, and never a test version", () => {
  const refs = ["v0.8.9", "v0.8.10", "v0.10.0-rc.1", "v0.7.12"].map((set) => `0123abcd\trefs/tags/self-hosted/${set}`);
  assertEquals(newestSet(refs.join("\n")), "self-hosted/v0.8.10");
  assertEquals(newestSet(""), undefined);
});

Deno.test("an image counts when the set has another version of it, or no longer names it", () => {
  const ours = versions(`
    image: supabase/gotrue:v2.199.0@sha256:85c8323c
    image: supabase/storage-api:v1.98.7@sha256:4d72e2a4
    image: postgrest/postgrest:v14.18@sha256:c7cd7e26
FROM supabase/edge-runtime:v1.79.2@sha256:24e7dcf9 AS bundle`);
  const set = versions(`
    image: supabase/studio:2026.12.21-sha-0ceff90
    image: supabase/gotrue:v2.200.0
    image: postgrest/postgrest:v14.18
    image: supabase/edge-runtime:v1.79.2`);
  assertEquals(differences(ours, set), [
    "supabase/gotrue: v2.199.0 here, v2.200.0 in the set",
    "supabase/storage-api: v1.98.7 here, not named in the set",
  ]);
});
