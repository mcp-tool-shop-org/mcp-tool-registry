// tests/submission-guard.test.mjs
// Verifies submission PR ownership, bot-authored PR limits, batched lookups,
// same-issue tool-ID edit protection, and workflow hardening
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  extractLinkedIssueNumbers,
  evaluateSubmissionGuard,
  fetchIssueAuthorsBatch,
  runSubmissionGuard
} from "../scripts/submission-guard.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.join(__dirname, "..")
const guardScript = path.join(rootDir, "scripts", "submission-guard.mjs")
const workflowPath = path.join(
  rootDir,
  ".github",
  "workflows",
  "operations.yml"
)

function makeFakeGh(fixtures) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-gh-"))
  const stateFile = path.join(dir, "calls.json")
  const fixtureFile = path.join(dir, "fixtures.json")
  fs.writeFileSync(fixtureFile, JSON.stringify(fixtures), "utf8")
  fs.writeFileSync(stateFile, "[]", "utf8")

  const shimJs = path.join(dir, "gh-shim.mjs")
  fs.writeFileSync(
    shimJs,
    `import fs from "node:fs"
const args = process.argv.slice(2)
const fixtures = JSON.parse(fs.readFileSync(${JSON.stringify(fixtureFile)}, "utf8"))
const calls = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, "utf8"))
const entry = { args }
if (args[0] === "issue" && args[1] === "comment") {
  const idx = args.indexOf("--body-file")
  if (idx !== -1 && args[idx + 1] && fs.existsSync(args[idx + 1])) {
    entry.commentBody = fs.readFileSync(args[idx + 1], "utf8")
  }
}
calls.push(entry)
fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(calls), "utf8")

if (args[0] === "issue" && args[1] === "list") {
  process.stdout.write(JSON.stringify(fixtures.openIssues || []))
} else if (args[0] === "pr" && args[1] === "list") {
  process.stdout.write(JSON.stringify(fixtures.openPrs || []))
} else if (args[0] === "repo" && args[1] === "view") {
  const repo = fixtures.repo || { owner: { login: "mcp-tool-shop-org" }, name: "mcp-tool-registry" }
  process.stdout.write(JSON.stringify(repo))
} else if (args[0] === "api" && args[1] === "graphql") {
  const queryArg = args.find(a => a.startsWith("query=")) || ""
  const repository = {}
  const errors = []
  for (const match of queryArg.matchAll(/i(\\d+):\\s*issue\\(number:\\s*(\\d+)\\)/g)) {
    const num = match[2]
    const author = (fixtures.issueAuthors || {})[num]
    if (!author) {
      repository[\`i\${num}\`] = null
      errors.push({ message: \`Could not resolve to an Issue with the number of \${num}.\` })
    } else {
      repository[\`i\${num}\`] = { number: Number(num), author: { login: author } }
    }
  }
  const payload = errors.length > 0 ? { data: { repository }, errors } : { data: { repository } }
  process.stdout.write(JSON.stringify(payload))
} else if (args[0] === "issue" && args[1] === "view") {
  const num = args[2]
  const author = (fixtures.issueAuthors || {})[num]
  if (!author) {
    process.stderr.write(\`Issue #\${num} not found\\n\`)
    process.exit(1)
  }
  process.stdout.write(JSON.stringify({ author: { login: author } }))
} else if (args[0] === "issue" && (args[1] === "comment" || args[1] === "close")) {
  process.stdout.write("")
} else {
  process.stderr.write(\`Unexpected gh call: \${args.join(" ")}\\n\`)
  process.exit(1)
}
`,
    "utf8"
  )

  if (process.platform === "win32") {
    const cscPath =
      "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe"
    const csPath = path.join(dir, "gh-stub.cs")
    const exePath = path.join(dir, "gh.exe")
    const escapeCs = s => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
    fs.writeFileSync(
      csPath,
      `using System;
using System.Diagnostics;
using System.Text;
class Program {
  static string Quote(string arg) {
    if (arg.Length > 0 && arg.IndexOfAny(new char[] { ' ', '\\t', '\\"' }) == -1) return arg;
    var sb = new StringBuilder("\\"");
    int bs = 0;
    foreach (char c in arg) {
      if (c == '\\\\') { bs++; }
      else if (c == '"') { sb.Append('\\\\', bs * 2 + 1).Append('"'); bs = 0; }
      else { sb.Append('\\\\', bs).Append(c); bs = 0; }
    }
    sb.Append('\\\\', bs * 2).Append('"');
    return sb.ToString();
  }
  static int Main(string[] args) {
    var sb = new StringBuilder(Quote("${escapeCs(shimJs)}"));
    foreach (var a in args) sb.Append(' ').Append(Quote(a));
    var psi = new ProcessStartInfo("${escapeCs(process.execPath)}", sb.ToString());
    psi.UseShellExecute = false;
    using (var p = Process.Start(psi)) {
      p.WaitForExit();
      return p.ExitCode;
    }
  }
}
`,
      "utf8"
    )
    const compile = spawnSync(
      cscPath,
      ["/nologo", "/target:exe", `/out:${exePath}`, csPath],
      { encoding: "utf8" }
    )
    assert.equal(
      compile.status,
      0,
      `Failed to compile fake gh.exe: ${compile.stdout}\n${compile.stderr}`
    )
  } else {
    const shPath = path.join(dir, "gh")
    fs.writeFileSync(
      shPath,
      `#!/bin/sh\nexec "${process.execPath}" "${shimJs}" "$@"\n`,
      "utf8"
    )
    fs.chmodSync(shPath, 0o755)
  }

  return {
    dir,
    readCalls: () => JSON.parse(fs.readFileSync(stateFile, "utf8")),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe("extractLinkedIssueNumbers", () => {
  it("extracts exact issue numbers without partial prefix matches", () => {
    assert.deepEqual(extractLinkedIssueNumbers("Closes #10"), [10])
    assert.ok(!extractLinkedIssueNumbers("Closes #10").includes(1))
    assert.deepEqual(
      extractLinkedIssueNumbers("Automated PR.\n\nCloses #9\nCloses #12"),
      [9, 12]
    )
    assert.deepEqual(extractLinkedIssueNumbers("Closes #9 and Closes #9"), [9])
    assert.deepEqual(extractLinkedIssueNumbers(""), [])
    assert.deepEqual(extractLinkedIssueNumbers(null), [])
  })
})

describe("evaluateSubmissionGuard (Insight 49e2b9cd & 9e7bf2b4)", () => {
  const existingPrLegacy = {
    number: 10,
    headRefName: "tool/existing-open-pr-marker-id",
    body: "Automated PR generated from Issue #9.\n\nCloses #9",
    author: { login: "app/github-actions" },
    labels: [{ name: "auto-generated" }, { name: "needs-review" }]
  }
  const existingPrScoped = {
    ...existingPrLegacy,
    headRefName: "tool/existing-open-pr-marker-id-issue-9"
  }

  it("rejects contributor-b opening issue #11 for the same TOOL_ID (legacy and scoped branch)", () => {
    for (const pr of [existingPrLegacy, existingPrScoped]) {
      const result = evaluateSubmissionGuard({
        author: "contributor-b",
        issueNumber: 11,
        toolId: "existing-open-pr-marker-id",
        openIssues: [{ number: 11 }],
        openPrs: [pr],
        issueAuthors: { 9: "contributor-a" }
      })
      assert.equal(result.allowed, false)
      assert.equal(result.toolConflicts.length, 1)
      assert.equal(result.toolConflicts[0].number, 10)
      assert.match(result.message, /existing-open-pr-marker-id/)
      assert.match(result.message, /PR #10/)
    }
  })

  it("allows contributor-a editing issue #9 that owns open PR #10 with matching TOOL_ID", () => {
    for (const pr of [existingPrLegacy, existingPrScoped]) {
      const result = evaluateSubmissionGuard({
        author: "contributor-a",
        issueNumber: 9,
        toolId: "existing-open-pr-marker-id",
        openIssues: [{ number: 9 }],
        openPrs: [pr],
        issueAuthors: { 9: "contributor-a" }
      })
      assert.equal(result.allowed, true)
      assert.equal(result.toolConflicts.length, 0)
      assert.equal(result.activeIssues.length, 0)
      assert.equal(result.activePrs.length, 0)
    }
  })

  it("rejects same-issue TOOL_ID edit when open PR #10 belongs to a different tool ID (Insight 9e7bf2b4)", () => {
    for (const issueAuthors of [{ 9: "contributor-a" }, {}]) {
      const result = evaluateSubmissionGuard({
        author: "contributor-a",
        issueNumber: 9,
        toolId: "new-squatted-tool-id",
        openIssues: [{ number: 9 }],
        openPrs: [existingPrScoped],
        issueAuthors
      })
      assert.equal(result.allowed, false)
      assert.equal(result.activePrs.length, 1)
      assert.equal(result.activePrs[0].number, 10)
      assert.match(result.message, /one active submission at a time/i)
      assert.match(result.message, /PR #10/)
    }
  })

  it("rejects same-issue edit when a PR closes the issue on a mismatched issue-scoped branch", () => {
    const result = evaluateSubmissionGuard({
      author: "contributor-a",
      issueNumber: 9,
      toolId: "existing-open-pr-marker-id",
      openIssues: [{ number: 9 }],
      openPrs: [
        {
          ...existingPrScoped,
          headRefName: "tool/existing-open-pr-marker-id-issue-99"
        }
      ],
      issueAuthors: { 9: "contributor-a" }
    })
    assert.equal(result.allowed, false)
    assert.equal(result.toolConflicts.length, 1)
    assert.equal(result.activePrs.length, 1)
  })

  it("rejects contributor-a opening a second issue #12 for a different TOOL_ID while bot-authored PR #10 is open", () => {
    const result = evaluateSubmissionGuard({
      author: "contributor-a",
      issueNumber: 12,
      toolId: "second-tool-id",
      openIssues: [{ number: 12 }],
      openPrs: [existingPrScoped],
      issueAuthors: { 9: "contributor-a" }
    })
    assert.equal(result.allowed, false)
    assert.equal(result.toolConflicts.length, 0)
    assert.equal(result.activePrs.length, 1)
    assert.equal(result.activePrs[0].number, 10)
    assert.match(result.message, /one active submission at a time/i)
    assert.match(result.message, /PR #10/)
  })

  it("uses exact boundary matching so Closes #10 does not count as owning issue #1", () => {
    const result = evaluateSubmissionGuard({
      author: "contributor-b",
      issueNumber: 1,
      toolId: "existing-open-pr-marker-id",
      openIssues: [{ number: 1 }],
      openPrs: [
        {
          number: 10,
          headRefName: "tool/existing-open-pr-marker-id-issue-10",
          body: "Automated PR.\n\nCloses #10",
          author: { login: "app/github-actions" },
          labels: [{ name: "auto-generated" }]
        }
      ],
      issueAuthors: { 10: "contributor-a" }
    })
    assert.equal(result.allowed, false)
    assert.equal(result.toolConflicts.length, 1)
  })

  it("rejects direct tool-submission PRs authored by the same contributor", () => {
    const result = evaluateSubmissionGuard({
      author: "contributor-a",
      issueNumber: 14,
      toolId: "brand-new-tool",
      openIssues: [{ number: 14 }],
      openPrs: [
        {
          number: 13,
          headRefName: "feat/manual-tool",
          body: "Manual PR",
          author: { login: "contributor-a" },
          labels: [{ name: "tool-submission" }]
        }
      ],
      issueAuthors: {}
    })
    assert.equal(result.allowed, false)
    assert.equal(result.activePrs.length, 1)
    assert.equal(result.activePrs[0].number, 13)
  })
})

describe("fetchIssueAuthorsBatch (Insight c41cfdd0)", () => {
  it("returns empty object without calling gh when no issues need lookup", () => {
    const authors = fetchIssueAuthorsBatch([], {
      runGh: () => {
        throw new Error("gh should not be called")
      }
    })
    assert.deepEqual(authors, {})
  })

  it("chunks >100 issue lookups into batched GraphQL calls and falls back to gh repo view", () => {
    const calls = []
    const issueNumbers = Array.from({ length: 120 }, (_, i) => i + 1)
    const authors = fetchIssueAuthorsBatch(issueNumbers, {
      env: {},
      runGh: args => {
        calls.push(args)
        if (args[0] === "repo" && args[1] === "view") {
          return JSON.stringify({
            owner: { login: "mcp-tool-shop-org" },
            name: "mcp-tool-registry"
          })
        }
        if (args[0] === "api" && args[1] === "graphql") {
          const query = args.find(a => a.startsWith("query="))
          const repository = {}
          for (const m of query.matchAll(/i(\d+): issue\(number: (\d+)\)/g)) {
            repository[`i${m[1]}`] = {
              number: Number(m[2]),
              author: { login: `user-${m[2]}` }
            }
          }
          return JSON.stringify({ data: { repository } })
        }
        throw new Error(`Unexpected call: ${args.join(" ")}`)
      }
    })

    // 1 repo view + 2 GraphQL batches (100 + 20) instead of 120 serial calls
    assert.equal(calls.length, 3)
    assert.equal(authors[1], "user-1")
    assert.equal(authors[120], "user-120")
  })

  it("fails closed when GraphQL returns errors", () => {
    assert.throws(
      () =>
        fetchIssueAuthorsBatch([999], {
          env: { GITHUB_REPOSITORY: "mcp-tool-shop-org/mcp-tool-registry" },
          runGh: () =>
            JSON.stringify({
              data: { repository: { i999: null } },
              errors: [{ message: "Not found" }]
            })
        }),
      /GraphQL issue lookup failed/
    )
  })
})

describe("runSubmissionGuard validation and CLI subprocess", () => {
  it("fails closed when TOOL_ID is missing or invalid", () => {
    const missing = runSubmissionGuard(
      { ISSUE_AUTHOR: "contributor-a", ISSUE_NUMBER: "5" },
      {
        runGh: () => {
          throw new Error("gh should not be called")
        }
      }
    )
    assert.equal(missing.exitCode, 1)

    const invalid = runSubmissionGuard(
      {
        ISSUE_AUTHOR: "contributor-a",
        ISSUE_NUMBER: "5",
        TOOL_ID: "INVALID_ID!"
      },
      {
        runGh: () => {
          throw new Error("gh should not be called")
        }
      }
    )
    assert.equal(invalid.exitCode, 1)
  })

  it("rejects conflicting TOOL_ID via real CLI subprocess and cleans up temp comment file", () => {
    const fakeGh = makeFakeGh({
      openIssues: [{ number: 11 }],
      openPrs: [
        {
          number: 10,
          headRefName: "tool/existing-open-pr-marker-id",
          body: "Automated PR generated from Issue #9.\n\nCloses #9",
          author: { login: "app/github-actions" },
          labels: [{ name: "auto-generated" }, { name: "needs-review" }]
        }
      ],
      issueAuthors: { 9: "contributor-a" }
    })

    try {
      const pathKey =
        Object.keys(process.env).find(k => k.toLowerCase() === "path") || "PATH"
      const res = spawnSync(process.execPath, [guardScript], {
        cwd: rootDir,
        encoding: "utf8",
        env: {
          ...process.env,
          [pathKey]: `${fakeGh.dir}${path.delimiter}${process.env[pathKey] || ""}`,
          GH_HOST: "invalid.localhost",
          GITHUB_REPOSITORY: "mcp-tool-shop-org/mcp-tool-registry",
          ISSUE_AUTHOR: "contributor-b",
          ISSUE_NUMBER: "11",
          TOOL_ID: "existing-open-pr-marker-id"
        }
      })

      assert.equal(
        res.status,
        1,
        `stderr: ${res.stderr}\nstdout: ${res.stdout}`
      )
      const calls = fakeGh.readCalls()
      const commentCall = calls.find(
        c => c.args[0] === "issue" && c.args[1] === "comment"
      )
      const closeCall = calls.find(
        c => c.args[0] === "issue" && c.args[1] === "close"
      )
      assert.ok(commentCall, "Expected gh issue comment call")
      assert.ok(closeCall, "Expected gh issue close call")
      assert.match(commentCall.commentBody, /PR #10/)
      assert.match(commentCall.commentBody, /existing-open-pr-marker-id/)

      const bodyFileIdx = commentCall.args.indexOf("--body-file")
      const tempCommentPath = commentCall.args[bodyFileIdx + 1]
      assert.equal(
        fs.existsSync(tempCommentPath),
        false,
        "Temp comment file must be removed after posting"
      )
    } finally {
      fakeGh.cleanup()
    }
  })

  it("blocks same-issue TOOL_ID edit bypass via real CLI subprocess (Insight 9e7bf2b4)", () => {
    const fakeGh = makeFakeGh({
      openIssues: [{ number: 9 }],
      openPrs: [
        {
          number: 10,
          headRefName: "tool/original-tool-issue-9",
          body: "Automated PR generated from Issue #9.\n\nCloses #9",
          author: { login: "app/github-actions" },
          labels: [{ name: "auto-generated" }, { name: "needs-review" }]
        }
      ],
      issueAuthors: { 9: "contributor-a" }
    })

    try {
      const pathKey =
        Object.keys(process.env).find(k => k.toLowerCase() === "path") || "PATH"
      const res = spawnSync(process.execPath, [guardScript], {
        cwd: rootDir,
        encoding: "utf8",
        env: {
          ...process.env,
          [pathKey]: `${fakeGh.dir}${path.delimiter}${process.env[pathKey] || ""}`,
          GH_HOST: "invalid.localhost",
          GITHUB_REPOSITORY: "mcp-tool-shop-org/mcp-tool-registry",
          ISSUE_AUTHOR: "contributor-a",
          ISSUE_NUMBER: "9",
          TOOL_ID: "different-squatted-tool"
        }
      })

      assert.equal(
        res.status,
        1,
        `stderr: ${res.stderr}\nstdout: ${res.stdout}`
      )
      const calls = fakeGh.readCalls()
      const commentCall = calls.find(
        c => c.args[0] === "issue" && c.args[1] === "comment"
      )
      assert.ok(commentCall, "Expected gh issue comment call")
      assert.match(commentCall.commentBody, /PR #10/)
    } finally {
      fakeGh.cleanup()
    }
  })

  it("allows editing the owning issue with matching TOOL_ID via real CLI subprocess", () => {
    const fakeGh = makeFakeGh({
      openIssues: [{ number: 9 }],
      openPrs: [
        {
          number: 10,
          headRefName: "tool/existing-open-pr-marker-id-issue-9",
          body: "Automated PR generated from Issue #9.\n\nCloses #9",
          author: { login: "app/github-actions" },
          labels: [{ name: "auto-generated" }, { name: "needs-review" }]
        }
      ],
      issueAuthors: { 9: "contributor-a" }
    })

    try {
      const pathKey =
        Object.keys(process.env).find(k => k.toLowerCase() === "path") || "PATH"
      const res = spawnSync(process.execPath, [guardScript], {
        cwd: rootDir,
        encoding: "utf8",
        env: {
          ...process.env,
          [pathKey]: `${fakeGh.dir}${path.delimiter}${process.env[pathKey] || ""}`,
          GH_HOST: "invalid.localhost",
          GITHUB_REPOSITORY: "mcp-tool-shop-org/mcp-tool-registry",
          ISSUE_AUTHOR: "contributor-a",
          ISSUE_NUMBER: "9",
          TOOL_ID: "existing-open-pr-marker-id"
        }
      })

      assert.equal(
        res.status,
        0,
        `stderr: ${res.stderr}\nstdout: ${res.stdout}`
      )
      const calls = fakeGh.readCalls()
      assert.equal(calls.length, 2, "Expected only issue list + pr list calls")
      assert.equal(
        calls.some(c => c.args[1] === "comment" || c.args[1] === "close"),
        false
      )
    } finally {
      fakeGh.cleanup()
    }
  })

  it("resolves 100 open auto-generated PRs in 3 total gh calls (O(1) batch GraphQL, Insight c41cfdd0)", () => {
    const openPrs = []
    const issueAuthors = {}
    for (let i = 1; i <= 100; i++) {
      openPrs.push({
        number: 1000 + i,
        headRefName: `tool/tool-${i}-issue-${i}`,
        body: `Automated PR generated from Issue #${i}.\n\nCloses #${i}`,
        author: { login: "app/github-actions" },
        labels: [{ name: "auto-generated" }]
      })
      issueAuthors[i] = `other-user-${i}`
    }

    const fakeGh = makeFakeGh({
      openIssues: [{ number: 500 }],
      openPrs,
      issueAuthors
    })

    try {
      const pathKey =
        Object.keys(process.env).find(k => k.toLowerCase() === "path") || "PATH"
      const start = Date.now()
      const res = spawnSync(process.execPath, [guardScript], {
        cwd: rootDir,
        encoding: "utf8",
        env: {
          ...process.env,
          [pathKey]: `${fakeGh.dir}${path.delimiter}${process.env[pathKey] || ""}`,
          GH_HOST: "invalid.localhost",
          GITHUB_REPOSITORY: "mcp-tool-shop-org/mcp-tool-registry",
          ISSUE_AUTHOR: "new-contributor",
          ISSUE_NUMBER: "500",
          TOOL_ID: "brand-new-tool"
        }
      })
      const elapsedMs = Date.now() - start

      assert.equal(
        res.status,
        0,
        `stderr: ${res.stderr}\nstdout: ${res.stdout}`
      )
      const calls = fakeGh.readCalls()
      // 1 gh issue list + 1 gh pr list + 1 batched gh api graphql = 3 calls (down from 102)
      assert.equal(calls.length, 3, `Expected 3 gh calls, got ${calls.length}`)
      assert.equal(
        calls.some(c => c.args[0] === "issue" && c.args[1] === "view"),
        false,
        "Must not spawn serial gh issue view subprocesses"
      )
      assert.equal(calls[2].args[0], "api")
      assert.equal(calls[2].args[1], "graphql")
      console.log(
        `[bench] 100 open auto-generated PRs: ${calls.length} gh calls in ${elapsedMs}ms`
      )
    } finally {
      fakeGh.cleanup()
    }
  })
})

describe(".github/workflows/operations.yml hardening", () => {
  const workflow = fs.readFileSync(workflowPath, "utf8")

  it("passes TOOL_ID to submission-guard.mjs", () => {
    assert.match(
      workflow,
      /TOOL_ID:\s*\$\{\{\s*steps\.parse\.outputs\.tool_id\s*\}\}[\s\S]*?run:\s*node scripts\/submission-guard\.mjs/
    )
  })

  it("scopes submission branches to tool/${TOOL_ID}-issue-${ISSUE_NUMBER}", () => {
    assert.match(workflow, /tool\/\$\{TOOL_ID\}-issue-\$\{ISSUE_NUMBER\}/)
    assert.match(
      workflow,
      /const head = `tool\/\$\{toolId\}-issue-\$\{context\.issue\.number\}`;/
    )
  })

  it("uses --force-with-lease instead of raw git push -f", () => {
    assert.match(workflow, /git push --force-with-lease origin/)
    assert.doesNotMatch(workflow, /git push -f\b/)
  })

  it("validates Closes #<issue> before reusing an existing open PR", () => {
    assert.match(
      workflow,
      /new RegExp\(`\\\\bCloses #\$\{context\.issue\.number\}\\\\b`\)/
    )
    assert.match(workflow, /Refusing to reuse PR/)
  })
})
