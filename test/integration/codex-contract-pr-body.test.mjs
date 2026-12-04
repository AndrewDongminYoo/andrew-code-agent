import assert from "node:assert/strict";
import test from "node:test";
import { refreshContractPrBody } from "../../.github/scripts/refresh-codex-contract-pr-body.mjs";

const repository = "AndrewDongminYoo/andrew-code-agent";
const pullUrl = `https://api.github.com/repos/${repository}/pulls/158`;
const responsesUrl = "https://api.openai.com/v1/responses";
const originalBody = "Upstream release and contract digest.\n\nAuthenticated smoke still required.\n";
const summary = "Update the runtime pin to Codex 0.174.0.";
const pinDiff = "@@ -1 +1 @@\n-export const version = '0.173.0';\n+export const version = '0.174.0';";

function pull(overrides = {}) {
  return {
    number: 158,
    draft: false,
    state: "open",
    user: { login: "github-actions[bot]", type: "Bot" },
    base: { ref: "main", sha: "a".repeat(40), repo: { full_name: repository } },
    head: { ref: "automation/codex-contract-0.174.0", sha: "b".repeat(40), repo: { full_name: repository } },
    body: originalBody,
    changed_files: 1,
    ...overrides,
  };
}

function changedFile(filename, patch) {
  return { filename, status: "modified", additions: 1, deletions: 1, patch };
}

function completed(bullets = [summary]) {
  return {
    status: "completed",
    output: [
      {
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: JSON.stringify({ bullets }) }],
      },
    ],
  };
}

function fixture({
  current = pull(),
  latest = current,
  event = { action: "ready_for_review", pull_request: pull() },
  files = [changedFile("src/constants.ts", pinDiff)],
  answer = Response.json(completed()),
  openaiKey = "fixture-openai",
} = {}) {
  const updates = [];
  const prompts = [];
  let reads = 0;
  const run = () => refreshContractPrBody({
    event: { sender: { type: "User" }, ...event },
    repository,
    githubToken: "fixture-github",
    openaiKey,
    request: async (url, options) => {
      const payload = options.body && JSON.parse(options.body);
      if (url === responsesUrl && options.method === "POST") {
        assert.equal(options.headers.Authorization, "Bearer fixture-openai");
        assert.equal(payload.store, false);
        prompts.push(JSON.parse(payload.input));
        return answer;
      }
      assert.equal(options.headers.Authorization, "Bearer fixture-github");
      if (url === pullUrl && options.method === "GET")
        return Response.json(reads++ === 0 ? current : latest);
      if (url === pullUrl && options.method === "PATCH") {
        updates.push(payload);
        return Response.json({ ...latest, body: payload.body });
      }
      const page = url.match(/\/files\?per_page=100&page=(\d+)$/)?.[1];
      assert.ok(url.startsWith(pullUrl) && page && options.method === "GET", `Unexpected request: ${options.method} ${url}`);
      const offset = (Number(page) - 1) * 100;
      return Response.json(files.slice(offset, offset + 100));
    },
  });
  return { prompts, run, updates };
}

test("updates only the PR body using its actual patch and preserves the latest release evidence", async () => {
  const maintainerEdit = `${originalBody}\nMaintainer note.\n`;
  const { prompts, run, updates } = fixture({ latest: pull({ body: maintainerEdit }) });
  await run();

  assert.equal(prompts.length, 1);
  assert.ok(JSON.stringify(prompts[0]).includes("src/constants.ts"));
  assert.ok(JSON.stringify(prompts[0]).includes("+export const version = '0.174.0';"));
  assert.equal(updates.length, 1);
  assert.deepEqual(Object.keys(updates[0]), ["body"]);
  assert.match(updates[0].body, /## Summary\n\n- Update the runtime pin to Codex 0\.174\.0\./);
  assert.ok(updates[0].body.includes(maintainerEdit));
});

test("replaces a previous generated summary without duplicating it", async () => {
  const first = fixture();
  await first.run();
  const second = fixture({
    current: pull({ body: first.updates[0].body }),
    answer: Response.json(completed(["Refresh the App Server contract."])),
  });
  await second.run();

  const [{ body }] = second.updates;
  assert.equal(body.match(/## Summary/g)?.length, 1);
  assert.match(body, /Refresh the App Server contract\./);
  assert.ok(!body.includes(summary));
  assert.ok(body.includes(originalBody));
});

test("pages through the diff and gives source changes priority over oversized generated patches", async () => {
  const generated = Array.from({ length: 100 }, (_, index) =>
    changedFile(`schemas/codex-app-server/${index}.json`, "@@ -1 +1 @@\n-old\n" + "+generated line\n".repeat(1_000)),
  );
  const files = [...generated, changedFile("src/constants.ts", pinDiff)];
  const { prompts, run, updates } = fixture({ current: pull({ changed_files: files.length }), files });
  await run();

  const input = JSON.stringify(prompts[0]);
  assert.ok(Buffer.byteLength(input) <= 128_000);
  assert.ok(input.includes("+export const version = '0.174.0';"));
  assert.ok(input.includes("schemas/codex-app-server/99.json"));
  assert.match(updates[0].body, /diff excerpts/i);
});

test("does not send a partial diff line when it exceeds the file budget", async () => {
  const files = [
    changedFile("src/constants.ts", pinDiff),
    changedFile("schemas/codex-app-server/large.json", "+" + "x".repeat(16_000)),
  ];
  const { prompts, run } = fixture({ current: pull({ changed_files: files.length }), files });
  await run();

  const input = JSON.stringify(prompts[0]);
  assert.ok(input.includes("schemas/codex-app-server/large.json"));
  assert.ok(!input.includes("+xxxxxxxx"));
});

test("file metadata cannot crowd the source patch out of a contract-wide summary", async () => {
  const generated = Array.from({ length: 1_138 }, (_, index) =>
    changedFile(`schemas/codex-app-server/v2/DetailedGeneratedContractResponse${index}.json`, "+new\n-old"),
  );
  const files = [...generated, changedFile("src/constants.ts", pinDiff)];
  const { prompts, run, updates } = fixture({ current: pull({ changed_files: files.length }), files });
  await run();

  const [input] = prompts;
  assert.ok(Buffer.byteLength(JSON.stringify(input)) <= 128_000);
  assert.ok(input.files.find(({ path }) => path === "src/constants.ts")?.patch?.includes("0.174.0"));
  assert.ok(input.omittedFileMetadata > 0);
  assert.equal(input.files.length + input.omittedFileMetadata, files.length);
  assert.match(updates[0].body, new RegExp(`File metadata for ${input.omittedFileMetadata} changed files was omitted`));
});

for (const [name, event, latest] of [
  ["an unrelated event", { action: "opened", pull_request: pull() }],
  ["a bot transition", { action: "ready_for_review", pull_request: pull(), sender: { type: "Bot" } }],
  ["a human-authored PR", { action: "ready_for_review", pull_request: pull({ user: { login: "maintainer", type: "User" } }) }],
  ["a fork", { action: "ready_for_review", pull_request: pull({ head: { ...pull().head, repo: { full_name: "Fork/andrew-code-agent" } } }) }],
  ["a changed head", undefined, pull({ head: { ...pull().head, sha: "c".repeat(40) } })],
  ["a changed base", undefined, pull({ base: { ...pull().base, sha: "c".repeat(40) } })],
  ["a return to draft", undefined, pull({ draft: true })],
]) {
  test(`leaves the body untouched for ${name}`, async () => {
    const { prompts, run, updates } = fixture({ event, latest });
    await run();
    assert.equal(updates.length, 0);
    if (event) assert.equal(prompts.length, 0);
  });
}

test("keeps the original body when the OpenAI request fails or returns invalid output", async () => {
  for (const answer of [
    new Response("unavailable", { status: 503 }),
    Response.json({ ...completed(), status: "incomplete" }),
    Response.json(completed(["Closes #42"])),
    Response.json({ status: "completed", output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "refusal", refusal: "I cannot summarize this." }] }] }),
  ]) {
    const { run, updates } = fixture({ answer });
    await assert.rejects(run, /OpenAI/);
    assert.equal(updates.length, 0);
  }
});

test("leaves the original body intact when the Actions secret is missing", async () => {
  const { prompts, run, updates } = fixture({ openaiKey: "" });
  await assert.rejects(run, /OPENAI_API_KEY/);
  assert.deepEqual(prompts, []);
  assert.deepEqual(updates, []);
});
