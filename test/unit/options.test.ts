import { describe, expect, it } from "vitest";
import { installChromeMock } from "./chromeMock";
installChromeMock();
const { completeness, leaves, setPath, getPath, newEntries } = await import("../../src/options/store");
const { statusText } = await import("../../src/popup/Popup");
const { emptyProfile } = await import("../../src/shared/profileSchema");

describe("options helpers", () => {
  it("completeness counts personal, work-auth, first education and preferences", () => {
    const p = emptyProfile();
    expect(completeness(p)).toBe(0);
    p.personal.firstName = "Ada";
    p.preferences.willingToRelocate = "yes";
    const c = completeness(p);
    expect(c).toBeGreaterThan(0);
    expect(c).toBeLessThan(10);
  });
  it("leaves treats arrays as leaves; paths round-trip", () => {
    const o = { a: { b: "x", c: [1, 2] } };
    expect(leaves(o)).toEqual([
      ["a.b", "x"],
      ["a.c", [1, 2]],
    ]);
    setPath(o, "a.b", "y");
    expect(getPath(o, "a.b")).toBe("y");
  });
  it("newEntries keeps only résumé list entries the profile lacks", () => {
    const have = [{ name: "AutoApply", description: "mine" }];
    const found = [
      { name: "auto-apply", description: "résumé" },
      { name: "Chess AI" },
      { name: "Chess AI" },
      { name: "" },
    ];
    expect(newEntries("projects", have, found)).toEqual([{ name: "Chess AI" }]);
    expect(newEntries("skills.technical", ["TypeScript"], ["typescript", "Go"])).toEqual(["Go"]);
    const job = { company: "Acme", title: "SWE" };
    expect(newEntries("experience", [job], [job, { ...job, title: "Intern" }])).toEqual([{ ...job, title: "Intern" }]);
  });
});

describe("popup status line", () => {
  const frame = (counts: Partial<Record<string, number>>, extra = {}) => ({
    frameId: 0,
    running: false,
    needsYou: [],
    counts: {
      total: 0,
      filled: 0,
      aiMatched: 0,
      aiDrafted: 0,
      needsYou: 0,
      failed: 0,
      prefilled: 0,
      skipped: 0,
      ...counts,
    },
    ...extra,
  });
  const r = (frames: object[]) => ({
    status: { frames: Object.fromEntries(frames.map((f, i) => [i, f])), updatedAt: 0 },
    model: "m",
    keysTotal: 1,
    keysHealthy: 1,
  });
  it("summarizes frames", () => {
    expect(statusText(null)).toBe("Not a job form");
    expect(statusText(r([frame({ total: 22, filled: 18, needsYou: 3 })]) as never)).toBe("Filled 18/22 · 3 need you");
    expect(statusText(r([frame({ total: 2 }, { running: true })]) as never)).toBe("Working…");
    expect(statusText(r([frame({ total: 2 }, { error: "All keys exhausted" })]) as never)).toBe(
      "Error: All keys exhausted",
    );
  });
});

describe("add an application by its link", () => {
  const page = (ld: string) => `<html><head><script type="application/ld+json">${ld}</script></head></html>`;
  const serve = (body: string, ok = true) =>
    (globalThis.fetch = (async () => new Response(body, { status: ok ? 200 : 404 })) as typeof fetch);
  it("reads the company and title from the posting's JSON-LD, else leaves them empty", async () => {
    const { readPosting } = await import("../../src/options/posting");
    const real = globalThis.fetch;
    try {
      serve(page(`{"@type":"JobPosting","title":" Security  Engineer ","hiringOrganization":{"name":"Ramp"}}`));
      expect(await readPosting("https://jobs.ashbyhq.com/ramp/1")).toEqual({
        company: "Ramp",
        title: "Security Engineer",
      });
      serve(page(`{"@graph":[{"@type":"JobPosting","title":"Intern","hiringOrganization":"Acme"}]}`));
      expect(await readPosting("https://x.com/jobs/1")).toEqual({ company: "Acme", title: "Intern" });
      serve(page(`{"@type":"JobPosting","title":"Intern","hiringOrganization":"Acme","datePosted":"2026-11-01"}`));
      expect((await readPosting("https://x.com/jobs/1")).postedAt).toBe(Date.parse("2026-11-01"));
      // A legal entity the posting never names goes by the brand its ATS address and description share.
      const themis = `{"@type":"JobPosting","title":"Dev","hiringOrganization":{"name":"Themis Solutions Inc."},"description":"&lt;p&gt;Clio is the leader. Join Clions.&lt;/p&gt;"}`;
      serve(page(themis));
      expect((await readPosting("https://clio.wd3.myworkdayjobs.com/en-US/Site/job/Dev_R1")).company).toBe("Clio");
      expect((await readPosting("https://x.com/jobs/1")).company).toBe("Themis Solutions Inc.");
      serve(page(themis.replace("Join Clions", "See our jobs")));
      expect((await readPosting("https://jobs.ashbyhq.com/themis/1")).company).toBe("Themis Solutions Inc.");
      serve(page(themis.replace("Clio is", "Themis Solutions is Clio,")));
      expect((await readPosting("https://clio.wd3.myworkdayjobs.com/en-US/Site/job/Dev_R1")).company).toBe(
        "Themis Solutions Inc.",
      );
      serve("<html><title>Careers</title></html>");
      expect(await readPosting("https://x.com/jobs/1")).toEqual({ company: "", title: "" });
      serve(page(`{"@type":"JobPosting","title":"Intern","hiringOrganization":"Acme"}`), false);
      expect(await readPosting("https://x.com/jobs/1")).toEqual({ company: "", title: "" });
      globalThis.fetch = (async () => Promise.reject(new TypeError("offline"))) as typeof fetch;
      expect(await readPosting("https://x.com/jobs/1")).toEqual({ company: "", title: "" });
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe("queue jobs by their links", () => {
  it("reads one link per line, once each, and a LinkedIn search's job as its posting", async () => {
    const { pastedLinks } = await import("../../src/options/components/QueuedJobs");
    expect(
      pastedLinks(
        " https://jobs.lever.co/a/1\n\nhttps://jobs.lever.co/a/1 https://www.linkedin.com/jobs/search/?keywords=x&currentJobId=42\n",
      ),
    ).toEqual(["https://jobs.lever.co/a/1", "https://www.linkedin.com/jobs/view/42/"]);
  });
});
